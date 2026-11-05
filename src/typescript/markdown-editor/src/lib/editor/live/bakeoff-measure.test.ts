// SPDX-License-Identifier: AGPL-3.0-only
import { afterAll, beforeAll, describe, it } from 'vitest'
import { commands } from 'vitest/browser'
import type { Node as PMNode, Schema } from '@tiptap/pm/model'
import { EditorState } from '@tiptap/pm/state'
import * as A from '@automerge/automerge/slim'
import { pmDocFromSpans, pmNodeToSpans } from '@automerge/prosemirror'
import { LoroDoc, type LoroMap } from 'loro-crdt'
import { LoroSyncPlugin, createNodeFromLoroObj, updateLoroToPmState, type LoroDocType, type LoroNodeContainerType } from 'loro-prosemirror'
import * as Y from 'yjs'
import { prosemirrorToYXmlFragment, ySyncPlugin, yXmlFragmentToProseMirrorRootNode } from 'y-prosemirror'
import { frames, waitFor } from '../../../test/utils'
import { after } from '../../../test/fixtures/live-edits'
import {
    bindings, corpus, corpusResults, editRound, initAutomerge, keystrokeRound, make, markdown, measure, mergeRound, plugin, session, writeResults,
    type Replicas, type RoundTrip,
} from '../../../test/live/bakeoff'
import { AutomergeSchema, automergeAdapter } from './automerge-adapter'

/**
 * The live-mode bake-off's measurements (docs/agent-2026-10-26/a-bakeoff.md):
 * every binding through the corpus, the edit round, the merge, a keystroke
 * and a peer's change at 221, 433 and 857 lines, Automerge's `spans`
 * profiled, and what Loro's and Yjs's changes give §3.2. Nothing here is
 * asserted; everything is written to `tmp/bakeoff/`. Skipped unless the
 * run is asked for:
 *
 *     BAKEOFF_MEASURE=1 ./node_modules/.bin/vitest run bakeoff-measure
 */
const suite = __BAKEOFF_MEASURE__ ? describe : describe.skip

// ==============================================================================
// Loro and Yjs, registered beside Automerge
// ==============================================================================

// Loro: `updateLoroToPmState` in, `createNodeFromLoroObj` out. Yjs:
// `prosemirrorToYXmlFragment` in, `yXmlFragmentToProseMirrorRootNode` out.
// Replicas sync in the binding's own terms: Loro's updates since the
// other's version vector, Yjs's update for the other's state vector (the
// payloads of y-protocols' SyncStep1 and 2).

/**
 * Loro's marks need a style each (how a mark expands over text typed at its
 * edge) before text can carry them: what `LoroSyncPlugin` configures on its
 * first state (`configLoroTextStyle`, not exported), done here by hand for a
 * document that never meets the plugin.
 */
function loroTextStyle(doc: LoroDocType, schema: Schema): void {
    doc.configTextStyle(Object.fromEntries(Object.entries(schema.marks).map(([name, type]) => [name, { expand: type.spec.inclusive !== false ? 'after' : 'none' }])))
}

bindings.set('loro', {
    roundTrip(schema: Schema, doc: PMNode): RoundTrip {
    const crdt = new LoroDoc() as unknown as LoroDocType
    loroTextStyle(crdt, schema)
    updateLoroToPmState(crdt, new Map(), EditorState.create({ schema, doc }))
    const bytes = crdt.export({ mode: 'snapshot' })
    const replica = new LoroDoc() as unknown as LoroDocType
    loroTextStyle(replica, schema)
    replica.import(bytes)
    return { doc: createNodeFromLoroObj(schema, replica.getMap('doc') as LoroMap<LoroNodeContainerType>, new Map()), bytes }
    },
    replicas(schema: Schema, doc: PMNode, text: string, count: number): Replicas {
    const first = new LoroDoc() as unknown as LoroDocType
    loroTextStyle(first, schema)
    updateLoroToPmState(first, new Map(), EditorState.create({ schema, doc }))
    const snapshot = first.export({ mode: 'snapshot' })
    const docs = Array.from({ length: count }, (_, i) => {
        if (i === 0) return first
        const replica = new LoroDoc() as unknown as LoroDocType
        replica.import(snapshot)
        return replica
    })
    return {
        replicas: docs.map((crdt) => ({
            extensions: [plugin('loroSync', () => LoroSyncPlugin({ doc: crdt as any }))],
            content: text,
            read: (s) => createNodeFromLoroObj(s, crdt.getMap('doc') as LoroMap<LoroNodeContainerType>, new Map()),
            bytes: () => crdt.export({ mode: 'snapshot' }),
            history: () => ({ changes: [...crdt.getAllChanges().values()].reduce((n, list) => n + list.length, 0), bytes: crdt.export({ mode: 'update' }).byteLength }),
        })),
        sync: () => {
            for (const a of docs) for (const b of docs) if (a !== b) b.import(a.export({ mode: 'update', from: b.oplogVersion() }))
        },
    }
    },
})

bindings.set('yjs', {
    roundTrip(schema: Schema, doc: PMNode): RoundTrip {
    const crdt = new Y.Doc()
    prosemirrorToYXmlFragment(doc, crdt.getXmlFragment('prosemirror'))
    const bytes = Y.encodeStateAsUpdate(crdt)
    const replica = new Y.Doc()
    Y.applyUpdate(replica, bytes)
    return { doc: yXmlFragmentToProseMirrorRootNode(replica.getXmlFragment('prosemirror'), schema), bytes }
    },
    replicas(_schema: Schema, doc: PMNode, text: string, count: number): Replicas {
    const first = new Y.Doc()
    prosemirrorToYXmlFragment(doc, first.getXmlFragment('prosemirror'))
    const update = Y.encodeStateAsUpdate(first)
    const docs = Array.from({ length: count }, (_, i) => {
        if (i === 0) return first
        const replica = new Y.Doc()
        Y.applyUpdate(replica, update)
        return replica
    })
    // Yjs keeps no history of its updates: count them as they are emitted.
    const emitted = docs.map((crdt) => {
        const seen = { changes: 1, bytes: update.byteLength }
        crdt.on('update', (u: Uint8Array) => { seen.changes++; seen.bytes += u.byteLength })
        return seen
    })
    return {
        replicas: docs.map((crdt, i) => ({
            extensions: [plugin('ySync', () => ySyncPlugin(crdt.getXmlFragment('prosemirror')))],
            history: () => ({ ...emitted[i] }),
            content: text,
            read: (s) => yXmlFragmentToProseMirrorRootNode(crdt.getXmlFragment('prosemirror'), s),
            bytes: () => Y.encodeStateAsUpdate(crdt),
        })),
        sync: () => {
            for (const a of docs) for (const b of docs) if (a !== b) Y.applyUpdate(b, Y.encodeStateAsUpdate(a, Y.encodeStateVector(b)))
        },
    }
    },
})

const ORDER = ['automerge (as parsed)', 'automerge', 'loro', 'yjs']

beforeAll(initAutomerge)
afterAll(async () => {
    if (__BAKEOFF_MEASURE__) await writeResults(ORDER)
})

/** The kitchen sink, its body (all but the front matter) repeated: 221, 433, 857 lines. */
function sinks(copies: number): string {
    const sink = corpus.find(([name]) => name === 'kitchen-sink')![1]
    const body = sink.slice(sink.indexOf('# Heading one'))
    return [sink, ...Array.from({ length: copies - 1 }, () => body)].join('\n\n')
}

suite.each(ORDER)('The corpus through %s', (binding) => {
    it.each(corpus)('%s', (name, text) => {
        corpusResults.push(measure(binding, name, text))
    })
})

suite.each(['automerge', 'loro', 'yjs'])('The edit round and the merge with %s', (binding) => {
    it('edits', async () => {
        await editRound(binding)
    })
    it('merges', async () => {
        await mergeRound(binding)
    })
})

suite.each(['editor alone', 'automerge', 'loro', 'yjs'])('A keystroke with %s', (binding) => {
    it.each([1, 2, 4])('in a note of %i kitchen sinks', async (copies) => {
        await keystrokeRound(binding, copies)
    }, 60_000)
})

// A peer's change: twenty keystrokes on one replica, then the sync that
// brings them to the other, timed (Automerge's and Yjs's bindings update
// the editor inside it: the published Automerge binding's `patchesToTr`
// reads `spans` of the document as it was, `A.view(after, headsBefore)`,
// for every change), and the time until the peer's editor shows them.
const remoteResults: Record<string, unknown>[] = []
suite.each(['automerge', 'loro', 'yjs'])('A peer\'s change with %s', (binding) => {
    it.each([1, 2, 4])('in a note of %i kitchen sinks', async (copies) => {
        const text = sinks(copies)
        const { set, editors: [a, b] } = await session(binding, text, 2)
        await frames()
        for (let i = 0; i < 20; i++) a.view.dispatch(a.state.tr.insertText('x', after(a, 'A body.')))
        const start = performance.now()
        set.sync()
        const syncMs = performance.now() - start
        await waitFor(() => markdown(b).includes('A body.' + 'x'.repeat(20)), 5000, 2).catch(() => {})
        remoteResults.push({ binding, copies, lines: text.split('\n').length, syncMs, visibleMs: performance.now() - start })
        await commands.writeFile('tmp/bakeoff/remote.json', JSON.stringify(remoteResults, null, 2))
    }, 60_000)
})

// Where the published Automerge binding's time goes: Automerge's `spans`
// against the conversions around it and the CRDT's own operations.
const profile: Record<string, unknown>[] = []
suite('Automerge\'s spans', () => {
    it.each([1, 2, 4])('profiled on %i kitchen sinks', async (copies) => {
        const { editor } = make(sinks(copies), { extensions: [AutomergeSchema] })
        const adapter = automergeAdapter(editor.schema)
        const doc = A.change(A.from({ text: '' }), (d: any) => A.updateSpans(d, ['text'], pmNodeToSpans(adapter, editor.state.doc), adapter.updateSpansConfig()))
        const time = (f: () => void) => {
            const start = performance.now()
            for (let i = 0; i < 20; i++) f()
            return (performance.now() - start) / 20
        }
        const spans = A.spans(doc, ['text'])
        const heads = A.getHeads(doc)
        let typed = A.clone(doc)
        const edited = A.change(A.clone(doc), (x: any) => A.splice(x, ['text'], 10, 0, 'x'))
        profile.push({
            copies,
            spans: spans.length,
            spansMs: time(() => A.spans(doc, ['text'])),
            spansOfAViewMs: time(() => A.spans(A.view(edited, heads), ['text'])),
            pmDocFromSpansMs: time(() => pmDocFromSpans(adapter, spans)),
            pmNodeToSpansMs: time(() => pmNodeToSpans(adapter, editor.state.doc)),
            spliceInAChangeMs: time(() => { typed = A.change(typed, (x: any) => A.splice(x, ['text'], 10, 0, 'x')) }),
            diffMs: time(() => A.diff(edited, heads, A.getHeads(edited))),
        })
        await commands.writeFile('tmp/bakeoff/profile.json', JSON.stringify(profile, null, 2))
    })
})

// ==============================================================================
// §3.2's unit: what Loro's and Yjs's changes give (Automerge's: bakeoff.test.ts)
// ==============================================================================

const probes: Record<string, unknown> = {}
suite('Changes as §3.2 needs them', () => {
    afterAll(async () => {
        await commands.writeFile('tmp/bakeoff/changes.json', JSON.stringify(probes, null, 2))
    })

    it('Loro: a change is an id (peer, counter) with deps by id, a message and a timestamp; no hash', async () => {
        const owner = new LoroDoc()
        owner.setPeerId('1')
        owner.setRecordTimestamp(true)
        owner.getText('text').insert(0, 'Hello')
        owner.commit({ message: 'auth:head-1' })
        owner.getText('text').insert(5, '!')
        owner.commit()
        owner.getText('text').insert(6, '!')
        owner.commit()
        const first = owner.getChangeAt({ peer: '1', counter: 0 })
        // Two commits without a message within the merge interval: one change?
        const later = owner.getChangeAt({ peer: '1', counter: 6 })
        // Commits merged into one change, by how they are made: with the
        // merge interval at 0 and at -1, and with a message on each.
        const commits = (setup: (doc: LoroDoc) => void, message?: (i: number) => string) => {
            const doc = new LoroDoc()
            doc.setPeerId('3')
            setup(doc)
            for (let i = 0; i < 2; i++) {
                doc.getText('text').insert(0, 'x')
                doc.commit(message ? { message: message(i) } : undefined)
            }
            const change = doc.getChangeAt({ peer: '3', counter: 1 })
            return `${change.counter}@3 length ${change.length}`
        }
        const inRange = owner.export({ mode: 'updates-in-range', spans: [{ id: { peer: '1', counter: 0 }, len: first.length }] })
        const commenter = new LoroDoc()
        commenter.setPeerId('2')
        commenter.import(owner.export({ mode: 'snapshot' }))
        commenter.getText('text').insert(7, ', world')
        commenter.commit({ message: 'auth:head-1' })
        const suggestionEnd = commenter.oplogFrontiers()
        owner.import(commenter.export({ mode: 'update', from: owner.oplogVersion() }))
        owner.getText('text').insert(0, '> ')
        owner.commit({ message: 'accept' })
        const acceptance = owner.getChangeAt(owner.oplogFrontiers()[0])
        probes.loro = {
            id: `${first.counter}@${first.peer}`,
            length: first.length,
            deps: first.deps,
            message: first.message,
            timestamp: first.timestamp,
            changeBytes: inRange.byteLength,
            laterCommitsMergedInto: `${later.counter}@${later.peer} length ${later.length}`,
            mergeInterval0: commits((doc) => doc.setChangeMergeInterval(0)),
            mergeIntervalMinus1: commits((doc) => doc.setChangeMergeInterval(-1)),
            messageOnEach: commits(() => {}, (i) => `m${i}`),
            sameMessageOnEach: commits(() => {}, () => 'm'),
            acceptanceDeps: acceptance.deps,
            acceptanceDependsOnSuggestion: acceptance.deps.some((d) => d.peer === suggestionEnd[0].peer && d.counter === suggestionEnd[0].counter),
            editorOfCharacter: Object.fromEntries([0, 3, 9].map((pos) => [owner.getText('text').toString()[pos], owner.getText('text').getEditorOf(pos)])),
            text: owner.getText('text').toString(),
        }
    })


    it('Yjs: an update is bytes; no id of its own, no deps, no author or message', async () => {
        const owner = new Y.Doc()
        const updates: Uint8Array[] = []
        owner.on('update', (update: Uint8Array) => updates.push(update))
        owner.getText('text').insert(0, 'Hello')
        const commenter = new Y.Doc()
        Y.applyUpdate(commenter, Y.encodeStateAsUpdate(owner))
        commenter.getText('text').insert(5, ', world')
        const suggestion = Y.encodeStateAsUpdate(commenter, Y.encodeStateVector(owner))
        Y.applyUpdate(owner, suggestion)
        const decoded = Y.decodeUpdate(updates[0])
        probes.yjs = {
            updateBytes: updates[0].byteLength,
            decodedUpdateKeys: Object.keys(decoded),
            firstStruct: { client: decoded.structs[0].id.client, clock: decoded.structs[0].id.clock },
            suggestionBytes: suggestion.byteLength,
            stateVector: Object.fromEntries(Y.decodeStateVector(Y.encodeStateVector(owner))),
            text: owner.getText('text').toString(),
        }
    })
})
