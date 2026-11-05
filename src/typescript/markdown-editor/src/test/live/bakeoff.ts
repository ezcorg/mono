// SPDX-License-Identifier: AGPL-3.0-only
import { commands } from 'vitest/browser'
import { Extension } from '@tiptap/core'
import { Node as PMNode, type Schema } from '@tiptap/pm/model'
import * as A from '@automerge/automerge/slim'
import { automergeWasmBase64 } from '@automerge/automerge/automerge.wasm.base64'
import { pmDocFromSpans, pmNodeToSpans, type DocHandle } from '@automerge/prosemirror'
import type { MarkdownEditor } from '../../lib/editor'
import { frames, trackEditors, waitFor } from '../utils'
import { EDIT_NOTE, EDITS, after, blockOf } from '../fixtures/live-edits'
import { AUTOMERGE_ATTRS, AutomergeSchema, automergeAdapter, automergeSync } from '../../lib/editor/live/automerge-adapter'

/**
 * The live-mode bake-off's harness (docs/agent-2026-10-26/a-bakeoff.md):
 * what a CRDT binding loses when the editor's documents go through it.
 * `src/lib/editor/live/bakeoff.test.ts` asserts the chosen binding
 * (Automerge, through `automerge-adapter.ts`); `bakeoff-measure.test.ts`
 * registers the others (`bindings`) and measures them all.
 *
 * For every document of the corpus (`src/test/fixtures/corpus`) and every
 * binding: the editor parses the Markdown, the document goes into the CRDT
 * the way the binding puts it there, the CRDT is saved to bytes and loaded
 * into a fresh replica (the sidecar a live session keeps), the document is
 * read back out, written as Markdown and compared with the text. Then, with
 * the binding's plugin on a real editor: the edit round
 * (`fixtures/live-edits.ts`) compared with what the editor writes without
 * the binding; and two editors on two replicas, edited concurrently,
 * synced, converged.
 */

// ==============================================================================
// The corpus
// ==============================================================================

const files = import.meta.glob('../fixtures/corpus/*.md', { query: '?raw', import: 'default', eager: true }) as Record<string, string>
/** Each document by its file's name, without the final newline (the editor
 *  writes none). */
export const corpus: [string, string][] = Object.entries(files)
    .map(([path, text]): [string, string] => [path.slice(path.lastIndexOf('/') + 1, -3), text.replace(/\n$/, '')])
    .sort(([a], [b]) => a.localeCompare(b))

export const { make } = trackEditors()

/**
 * What the Automerge adapter is known to lose, by document, and why; the
 * test asserts these stay lost (so a fix shows) and every other document
 * comes back byte for byte.
 *
 * - math: an inline node with content (`mathInline`, its TeX its text) is a
 *   marker with no end in Automerge's model; the text after it in the
 *   paragraph is read back into it.
 * - wikilinks: a mark on an inline leaf (`**[[bold link]]**`): an embed
 *   marker carries no marks (Loro and Yjs lose these too).
 */
export const AUTOMERGE_LOSES: Record<string, string> = {
    math: 'inline math swallows the rest of its paragraph',
    wikilinks: 'marks on wikilinks',
    'kitchen-sink': 'both of the above',
}

/** The editor's Markdown for a document of its schema. */
export const write = (editor: MarkdownEditor, doc: PMNode): string => (editor.storage as any).markdown.serializer.serialize(doc)
export const markdown = (editor: MarkdownEditor): string => write(editor, editor.state.doc)

// ==============================================================================
// Measuring what changed: the node trees compared
// ==============================================================================

// Two trees are compared as multisets of node and mark signatures, by type:
// a signature is the node's type, its attrs (the binding's own left out)
// and its child count, or, for text, the text and its marks. What the
// original has and the round trip does not is "lost or altered", counted
// against the original's type; attrs are compared node by node along the
// pre-order walk where the two walks hold the same type, which names the
// attribute that changed.

export interface TreeDiff {
    /** Nodes (by type) and marks (`mark:type`) of the original not found in the round trip. */
    lost: Record<string, number>
    /** Nodes and marks of the round trip not found in the original. */
    added: Record<string, number>
    /** `type.attr` that differ between nodes at the same place of the walk. */
    attrs: Record<string, number>
}

const internal = new Set<string>(AUTOMERGE_ATTRS)
const ownAttrs = (attrs: Record<string, unknown>) => Object.fromEntries(Object.entries(attrs).filter(([key]) => !internal.has(key)))

function signatures(doc: PMNode): { all: [string, string][]; nodes: PMNode[] } {
    const all: [string, string][] = []
    const nodes: PMNode[] = []
    doc.descendants((node) => {
        if (node.isText) {
            all.push(['text', JSON.stringify([node.text, node.marks.map((mark) => mark.toJSON())])])
            for (const mark of node.marks) all.push([`mark:${mark.type.name}`, JSON.stringify([node.text, mark.attrs])])
        } else {
            // An inline node carries marks too (a bold wikilink).
            all.push([node.type.name, JSON.stringify([ownAttrs(node.attrs), node.childCount, node.isTextblock ? node.textContent : null, node.marks.map((mark) => mark.toJSON())])])
            for (const mark of node.marks) all.push([`mark:${mark.type.name}`, JSON.stringify([node.type.name, ownAttrs(node.attrs), mark.attrs])])
            nodes.push(node)
        }
    })
    return { all, nodes }
}

export function treeDiff(before: PMNode, after: PMNode): TreeDiff {
    const a = signatures(before)
    const b = signatures(after)
    const count = (list: [string, string][]) => {
        const map = new Map<string, number>()
        for (const [type, sig] of list) map.set(`${type}\u0000${sig}`, (map.get(`${type}\u0000${sig}`) ?? 0) + 1)
        return map
    }
    const ca = count(a.all)
    const cb = count(b.all)
    const lost: Record<string, number> = {}
    const added: Record<string, number> = {}
    for (const [key, n] of ca) {
        const missing = n - (cb.get(key) ?? 0)
        if (missing > 0) lost[key.split('\u0000')[0]] = (lost[key.split('\u0000')[0]] ?? 0) + missing
    }
    for (const [key, n] of cb) {
        const extra = n - (ca.get(key) ?? 0)
        if (extra > 0) added[key.split('\u0000')[0]] = (added[key.split('\u0000')[0]] ?? 0) + extra
    }
    const attrs: Record<string, number> = {}
    for (let i = 0; i < Math.min(a.nodes.length, b.nodes.length); i++) {
        const x = a.nodes[i]
        const y = b.nodes[i]
        if (x.type !== y.type) continue
        const ax = ownAttrs(x.attrs)
        const ay = ownAttrs(y.attrs)
        for (const key of new Set([...Object.keys(ax), ...Object.keys(ay)])) {
            if (JSON.stringify(ax[key]) !== JSON.stringify(ay[key])) attrs[`${x.type.name}.${key}`] = (attrs[`${x.type.name}.${key}`] ?? 0) + 1
        }
        if (y.attrs.unknownAttrs) attrs[`${x.type.name}.<unknownAttrs>`] = (attrs[`${x.type.name}.<unknownAttrs>`] ?? 0) + 1
    }
    return { lost, added, attrs }
}

// ==============================================================================
// The bindings, each as: document in, bytes, document out
// ==============================================================================

// Each binding is driven by its explicit document-to-CRDT and CRDT-to-
// document functions, the ones its sync plugin runs on a session's first
// load and on every remote change. Automerge: `pmNodeToSpans` and
// `updateSpans` in, `spans` and `pmDocFromSpans` out, through the adapter;
// twice, with every node a block of its own (`AutomergeSchema`'s default,
// the adapter's strategy) and "as parsed", where the binding decides from
// a node's place which nodes get a marker. The measurement file adds Loro
// and Yjs.

export interface RoundTrip {
    /** The document read back from a replica loaded from the saved bytes. */
    doc: PMNode
    /** The saved CRDT. */
    bytes: Uint8Array
}

export interface Binding {
    roundTrip(schema: Schema, doc: PMNode): RoundTrip
    /** Replicas of a note with an editor's plugin each (none for "as parsed"). */
    replicas?(schema: Schema, doc: PMNode, text: string, count: number): Replicas
}

/** The bindings by name; `bakeoff-measure.test.ts` adds `loro` and `yjs`. */
export const bindings = new Map<string, Binding>()

function automergeRoundTrip(schema: Schema, doc: PMNode): RoundTrip {
    const adapter = automergeAdapter(schema)
    const spans = pmNodeToSpans(adapter, doc)
    const crdt = A.change(A.from({ text: '' }), (d: any) => A.updateSpans(d, ['text'], spans, adapter.updateSpansConfig()))
    const bytes = A.save(crdt)
    const replica = A.load<{ text: string }>(bytes)
    return { doc: pmDocFromSpans(adapter, A.spans(replica, ['text'])), bytes }
}

/** Automerge's slim build and its wasm as base64: what a host without a
 *  wasm loader in its bundler does. */
export const initAutomerge = () => A.initializeBase64Wasm(automergeWasmBase64)

// ==============================================================================
// Results, written for the note
// ==============================================================================

export interface CorpusResult {
    binding: string
    document: string
    identical: boolean
    /** The first line that differs, the original's and the round trip's. */
    firstDifference?: [string, string]
    error?: string
    diff?: TreeDiff
    /** Median of five runs: into the CRDT, saved, loaded, out. */
    ms: number
    bytes: number
    markdownBytes: number
}
export const corpusResults: CorpusResult[] = []
export const editResults: Record<string, unknown>[] = []
export const mergeResults: Record<string, unknown>[] = []

export const keystrokeResults: Record<string, unknown>[] = []

/** Every result so far to `tmp/bakeoff/` (results.json and table.md), for the note. */
export async function writeResults(order: string[]): Promise<void> {
    const BINDINGS = order
    await commands.writeFile('tmp/bakeoff/results.json', JSON.stringify({ corpus: corpusResults, edits: editResults, merge: mergeResults, keystrokes: keystrokeResults }, null, 2))
    const documents = [...new Set(corpusResults.map((r) => r.document))]
    const rows = ['| document | ' + BINDINGS.join(' | ') + ' |', '|---|' + BINDINGS.map(() => '---').join('|') + '|']
    for (const document of documents) {
        rows.push(`| ${document} | ` + BINDINGS.map((binding) => {
            const r = corpusResults.find((x) => x.binding === binding && x.document === document)
            if (!r) return ''
            if (r.error) return `error: ${r.error.slice(0, 60)}`
            const lost = r.diff ? Object.entries(r.diff.lost).map(([k, n]) => `${k}×${n}`).join(' ') : ''
            const attrs = r.diff ? Object.entries(r.diff.attrs).map(([k, n]) => `${k}×${n}`).join(' ') : ''
            return `${r.identical ? 'yes' : 'no'} ${r.ms.toFixed(2)}ms ${r.bytes}B${lost ? ` lost: ${lost}` : ''}${attrs ? ` attrs: ${attrs}` : ''}`
        }).join(' | ') + ' |')
    }
    for (const binding of BINDINGS) {
        const of = corpusResults.filter((r) => r.binding === binding)
        rows.push(`| **${binding}** | ${of.filter((r) => r.identical).length}/${of.length} identical |`)
    }
    await commands.writeFile('tmp/bakeoff/table.md', rows.join('\n') + '\n')
}

export function firstDifference(a: string, b: string): [string, string] {
    const la = a.split('\n')
    const lb = b.split('\n')
    for (let i = 0; i < Math.max(la.length, lb.length); i++) if (la[i] !== lb[i]) return [la[i] ?? '<end>', lb[i] ?? '<end>']
    return ['', '']
}

export function measure(binding: string, name: string, text: string): CorpusResult {
    // The editor carries `AutomergeSchema` for every binding, so the schemas
    // are the same; Loro and Yjs carry its two attributes like any other.
    const { editor } = make(text, { extensions: [AutomergeSchema.configure({ everyNodeABlock: binding !== 'automerge (as parsed)' })] })
    const doc = editor.state.doc
    const base = { binding, document: name, markdownBytes: new TextEncoder().encode(text).length }
    try {
        const times: number[] = []
        let result!: RoundTrip
        for (let i = 0; i < 5; i++) {
            const start = performance.now()
            result = bindings.get(binding)!.roundTrip(editor.schema, doc)
            times.push(performance.now() - start)
        }
        times.sort((x, y) => x - y)
        const out = write(editor, result.doc)
        const identical = out === text
        return {
            ...base,
            identical,
            ...(identical ? {} : { firstDifference: firstDifference(text, out) }),
            diff: treeDiff(doc, result.doc),
            ms: times[2],
            bytes: result.bytes.byteLength,
        }
    } catch (error) {
        return { ...base, identical: false, error: String((error as Error)?.message ?? error), ms: NaN, bytes: NaN }
    }
}

// ==============================================================================
// Replicas: a CRDT document per editor, synced in memory
// ==============================================================================

// A live session as each binding has one: the CRDT made from the note
// first (as a session starts from the file), then an editor whose plugin
// is bound to it; a second replica is loaded from the first's bytes (a
// peer joining), with an actor or peer id of its own. `sync` exchanges
// what each has that the other lacks, in the binding's own terms:
// Automerge's sync protocol (`generateSyncMessage`/`receiveSyncMessage`),
// Loro's updates since the other's version vector, Yjs's update for the
// other's state vector (the payloads of y-protocols' SyncStep1 and 2).

export interface Replica {
    /** The binding's plugin, for an editor on this replica. */
    extensions: Extension[]
    /** What the editor is made with (the plugin replaces it for Loro and Yjs). */
    content: string | Record<string, unknown>
    /** The document as the CRDT holds it now, read afresh. */
    read: (schema: Schema) => PMNode
    bytes: () => Uint8Array
    /** The units of change the replica holds (Automerge's changes, Loro's
     *  changes, Yjs's updates as emitted), and their bytes. */
    history: () => { changes: number; bytes: number }
}

export interface Replicas {
    replicas: Replica[]
    /** Every replica brought up to date with every other. */
    sync: () => void
}

/** The minimal `DocHandle` the Automerge binding drives: a document, its
 *  changes, and a patch event for every change, local or received. */
export class MemoryHandle<T> implements DocHandle<T> {
    private listeners = new Set<(payload: any) => void>()
    constructor(public current: A.Doc<T>) {}
    doc(): T { return this.current as T }
    change(fn: (doc: T) => void): void {
        const before = this.current
        this.current = A.change(this.current, fn as any)
        this.emit(before)
    }
    /** After `current` moved (a sync message applied): the patches between. */
    emit(before: A.Doc<T>): void {
        const after = this.current
        const patches = A.diff(after, A.getHeads(before), A.getHeads(after))
        if (patches.length === 0) return
        for (const listener of this.listeners) listener({ handle: this, doc: after, patches, patchInfo: { before, after, source: 'change' } })
    }
    on(_event: 'change', callback: (payload: any) => void): void { this.listeners.add(callback) }
    off(_event: 'change', callback: (payload: any) => void): void { this.listeners.delete(callback) }
}

/** An extension holding one ProseMirror plugin. */
export const plugin = (name: string, make: () => any) => Extension.create({ name, addProseMirrorPlugins: () => [make()] })

function automergeReplicas(schema: Schema, doc: PMNode, _text: string, count: number): Replicas {
    const adapter = automergeAdapter(schema)
    const first = A.change(A.from({ text: '' }), (d: any) => A.updateSpans(d, ['text'], pmNodeToSpans(adapter, doc), adapter.updateSpansConfig()))
    const saved = A.save(first)
    const handles = Array.from({ length: count }, (_, i) => new MemoryHandle<{ text: string }>(i === 0 ? first : A.load(saved)))
    const states = new Map<string, A.SyncState>()
    const state = (i: number, j: number) => states.get(`${i}>${j}`) ?? A.initSyncState()
    return {
        replicas: handles.map((handle) => ({
            extensions: [automergeSync(handle, ['text'])],
            content: pmDocFromSpans(adapter, A.spans(handle.current, ['text'])).toJSON(),
            read: (s) => pmDocFromSpans(automergeAdapter(s), A.spans(handle.current, ['text'])),
            bytes: () => A.save(handle.current),
            history: () => {
                const changes = A.getAllChanges(handle.current)
                return { changes: changes.length, bytes: changes.reduce((n, c) => n + c.byteLength, 0) }
            },
        })),
        sync: () => {
            for (let round = 0; round < 10; round++) {
                let sent = false
                for (let i = 0; i < count; i++) for (let j = 0; j < count; j++) {
                    if (i === j) continue
                    const [next, message] = A.generateSyncMessage(handles[i].current, state(i, j))
                    states.set(`${i}>${j}`, next)
                    if (!message) continue
                    sent = true
                    const before = handles[j].current
                    const [doc, received] = A.receiveSyncMessage(handles[j].current, state(j, i), message)
                    handles[j].current = doc
                    states.set(`${j}>${i}`, received)
                    handles[j].emit(before)
                }
                if (!sent) return
            }
        },
    }
}

bindings.set('automerge', { roundTrip: automergeRoundTrip, replicas: automergeReplicas })
bindings.set('automerge (as parsed)', { roundTrip: automergeRoundTrip })

/** An editor on each replica of a note, mounted, its plugin settled. */
export async function session(binding: string, text: string, count = 1) {
    const parsed = make(text, { extensions: [AutomergeSchema] }).editor
    const set = bindings.get(binding)!.replicas!(parsed.schema, parsed.state.doc, text, count)
    const editors = set.replicas.map((replica) => make({ content: replica.content as any, extensions: [AutomergeSchema, ...replica.extensions] }).editor)
    // Tiptap mounts after a tick, Loro's plugin reads its document after
    // another (a `setTimeout` in its view).
    await frames(3)
    return { set, editors }
}


// ==============================================================================
// The edit round, the merge, a keystroke
// ==============================================================================

/** The edit round on one binding: each edit's Markdown, shown and held, against an editor without it. */
export async function editRound(binding: string): Promise<Record<string, unknown>[]> {
    const control = make(EDIT_NOTE, { extensions: [AutomergeSchema] }).editor
    const { set, editors: [live] } = await session(binding, EDIT_NOTE)
    await frames()
    const record: Record<string, unknown>[] = []
    const check = (edit: string) => {
        const expected = markdown(control)
        const shown = markdown(live)
        const held = write(live, set.replicas[0].read(live.schema))
        record.push({ edit, history: set.replicas[0].history(), editorMatches: shown === expected, crdtMatches: held === expected, ...(shown === expected ? {} : { shown: firstDifference(expected, shown) }), ...(held === expected ? {} : { held: firstDifference(expected, held) }) })
    }
    check('(start)')
    for (const [edit, apply] of EDITS) {
        try {
            await apply(control)
            await apply(live)
            await frames()
            check(edit)
        } catch (error) {
            record.push({ edit, error: String((error as Error)?.message ?? error), stack: String((error as Error)?.stack).split("\n").slice(0, 8).join(" | ") })
        }
    }
    editResults.push({ binding, edits: record })
    return record
}

export const MERGE_NOTE = ['First paragraph.', '', 'Second paragraph.', '', '```ts', 'const x = 1', '```', '', 'Third paragraph.'].join('\n')

/** Two editors on two replicas, concurrent edits, synced: the rounds' results. */
export async function mergeRound(binding: string): Promise<Record<string, unknown>[]> {
    const results: Record<string, unknown>[] = []
    const { set, editors: [a, b] } = await session(binding, MERGE_NOTE, 2)
    const control = make(MERGE_NOTE, { extensions: [AutomergeSchema] }).editor
    const insert = (editor: MarkdownEditor, text: string, at: string) => editor.view.dispatch(editor.state.tr.insertText(text, after(editor, at)))
    const start = (editor: MarkdownEditor, text: string, block: string) => editor.view.dispatch(editor.state.tr.insertText(text, blockOf(editor, 'paragraph', block) + 1))
    const rounds: [string, () => void, () => void, () => void][] = [
        ['different paragraphs',
            () => insert(a, ' Alpha.', 'First paragraph.'),
            () => insert(b, ' Beta.', 'Third paragraph.'),
            () => { insert(control, ' Alpha.', 'First paragraph.'); insert(control, ' Beta.', 'Third paragraph.') }],
        ['one paragraph, its two ends',
            () => start(a, 'A: ', 'Second'),
            () => insert(b, ' :B', 'Second paragraph.'),
            () => { start(control, 'A: ', 'Second'); insert(control, ' :B', 'Second paragraph.') }],
    ]
    for (const [name, onA, onB, onControl] of rounds) {
        let error: string | undefined
        const begin = performance.now()
        try {
            onA()
            onB()
            onControl()
            set.sync()
            await waitFor(() => markdown(a) === markdown(b), 2000).catch(() => {})
        } catch (e) {
            error = String((e as Error)?.message ?? e)
        }
        const expected = markdown(control)
        results.push({
            binding,
            round: name,
            converged: markdown(a) === markdown(b),
            asExpected: markdown(a) === expected && markdown(b) === expected,
            crdtsAgree: write(a, set.replicas[0].read(a.schema)) === write(b, set.replicas[1].read(b.schema)),
            ms: performance.now() - begin,
            ...(markdown(a) === expected ? {} : { a: firstDifference(expected, markdown(a)) }),
            ...(markdown(b) === expected ? {} : { b: firstDifference(expected, markdown(b)) }),
            ...(error ? { error } : {}),
            bytes: set.replicas.map((replica) => replica.bytes().byteLength),
        })
    }
    mergeResults.push(...results)
    return results
}

/**
 * What a keystroke costs with a binding on: a character inserted at the
 * end of the kitchen sink's first paragraph, twenty times, the dispatch
 * timed (each binding does its work inside it). `editor alone` is the
 * baseline.
 */
export async function keystrokeRound(binding: string, copies: number): Promise<Record<string, unknown>> {
    // The kitchen sink, its body (all but the front matter) repeated.
    const sink = corpus.find(([name]) => name === 'kitchen-sink')![1]
    const body = sink.slice(sink.indexOf('# Heading one'))
    const text = [sink, ...Array.from({ length: copies - 1 }, () => body)].join('\n\n')
    const editor = binding === 'editor alone' ? make(text, { extensions: [AutomergeSchema] }).editor : (await session(binding, text)).editors[0]
    await frames()
    const times: number[] = []
    for (let i = 0; i < 20; i++) {
        const start = performance.now()
        editor.view.dispatch(editor.state.tr.insertText('x', after(editor, 'A body.')))
        times.push(performance.now() - start)
    }
    times.sort((x, y) => x - y)
    keystrokeResults.push({ binding, copies, lines: text.split('\n').length, medianMs: times[10], maxMs: times[19] })
    const result = keystrokeResults[keystrokeResults.length - 1]
    return result
}
