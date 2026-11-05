// SPDX-License-Identifier: AGPL-3.0-only
import { beforeAll, describe, expect, it } from 'vitest'
import { commands } from 'vitest/browser'
import { Node as TiptapNode } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'
import * as A from '@automerge/automerge/slim'
import { automergeWasmBase64 } from '@automerge/automerge/automerge.wasm.base64'
import { pmNodeToSpans } from '@automerge/prosemirror'
import { memoryVfs, type Signer } from '@joinezco/storage'
import type { MarkdownEditor } from '../index'
import { frames, trackEditors, waitFor } from '../../../test/utils'
import { EDIT_NOTE, EDITS, after } from '../../../test/fixtures/live-edits'
import { AutomergeSchema, automergeAdapter, canonicalJSON, plain } from './automerge-adapter'
import { EMBED_MARKS, amIndex, amSize, collect, toSpans } from './index-map'
import { LiveMode, ed25519Signer, liveSession, unknownContent, verifyEd25519, type LivePort, type LiveSession, type LiveSessionOptions } from './sync-plugin'

/**
 * The live session (`sync-plugin.ts`) over the Automerge adapter: the
 * index map against the binding's own conversion, the corpus through the
 * session's path, the edit round, two editors over a `MessageChannel`,
 * who wrote what, changes refused for their signatures, and what a
 * keystroke costs (the gate: under 5 ms at 857 lines; asserted under 10).
 */

const files = import.meta.glob('../../../test/fixtures/corpus/*.md', { query: '?raw', import: 'default', eager: true }) as Record<string, string>
const corpus: [string, string][] = Object.entries(files)
    .map(([path, text]): [string, string] => [path.slice(path.lastIndexOf('/') + 1, -3), text.replace(/\n$/, '')])
    .sort(([a], [b]) => a.localeCompare(b))
const corpusText = (name: string) => corpus.find(([n]) => n === name)![1]

/** What the session's path loses, so a document read back from the CRDT
 *  differs from the editor's: nothing any more. Inline math, lost by the
 *  published path, is held as an embed here (`EMBEDDED_TEXT`); marks on an
 *  inline node (a bold wikilink, the last loss) ride in its marker
 *  (`EMBED_MARKS`). */
const LOSSY = new Set<string>([])

const { make } = trackEditors()
const markdown = (editor: MarkdownEditor, doc: PMNode = editor.state.doc): string => (editor.storage as any).markdown.serializer.serialize(doc)

let alice: Signer
let bob: Signer
let carol: Signer
beforeAll(async () => {
    await A.initializeBase64Wasm(automergeWasmBase64)
    ;[alice, bob, carol] = await Promise.all([ed25519Signer(), ed25519Signer(), ed25519Signer()])
})

/** An editor on a live session, mounted and showing the document. */
async function open(text: string, options: LiveSessionOptions): Promise<{ editor: MarkdownEditor; session: LiveSession }> {
    const session = liveSession(options)
    const { editor } = make(text, { extensions: [session.extension] })
    await frames(3)
    await waitFor(() => session.ready, 3000)
    return { editor, session }
}

/** Both ends of a channel, started. */
function channel(): [LivePort, LivePort] {
    const { port1, port2 } = new MessageChannel()
    return [port1, port2]
}

/** Editors whose Markdown has not changed for a quarter second: the
 *  fences named by a file have emptied themselves (an edit of the editor's
 *  own once a fence's view mounts with no filesystem behind it). */
async function quiet(editors: MarkdownEditor[]): Promise<void> {
    let last = ''
    let since = performance.now()
    await waitFor(() => {
        const now = editors.map((editor) => markdown(editor)).join('\u0000')
        if (now !== last) {
            last = now
            since = performance.now()
        }
        return performance.now() - since > 250
    }, 5000, 25)
}

/** Every session's signatures made and changes applied, repeatedly, until
 *  the condition holds (messages cross the channels asynchronously). */
async function until(sessions: LiveSession[], condition: () => boolean, timeout = 4000): Promise<void> {
    await waitFor(async () => {
        await Promise.all(sessions.map((s) => s.flush()))
        await Promise.all(sessions.map((s) => s.settled()))
        return condition()
    }, timeout, 10)
}

// ==============================================================================
// The index map is the binding's conversion, computed without Automerge
// ==============================================================================

describe('The index map', () => {
    // Spans compared as plain values, keys sorted, `isEmbed: false` as absent.
    // Adjacent text spans of the same marks are one (the binding splits at
    // an inline node's end, which holds no unit).
    const merged = (spans: any[]) => spans.reduce((out: any[], span) => {
        const last = out[out.length - 1]
        if (span.type === 'text' && last?.type === 'text' && JSON.stringify(last.marks ?? {}) === JSON.stringify(span.marks ?? {})) last.value += span.value
        else out.push({ ...span })
        return out
    }, [])
    const normal = (spans: any[]) => canonicalJSON(merged(JSON.parse(raw(spans))))
    const raw = (spans: unknown) => canonicalJSON(JSON.parse(JSON.stringify(plain(spans), (key, value) => ((key === 'isEmbed' && value === false) || (key === 'marks' && Object.keys(value).length === 0) ? undefined : value))))

    it.each(corpus)('%s: units are what pmNodeToSpans writes, and amIndex counts them', (_name, text) => {
        const { editor } = make(text, { extensions: [AutomergeSchema] })
        const doc = editor.state.doc
        const units = collect(doc, 0, doc.content.size)
        // Inline math is an embed here (its TeX an attr), text in the
        // binding's: the two agree everywhere else.
        let math = false
        doc.descendants((node) => {
            if (node.type.name === 'mathInline') math = true
            return !math
        })
        // An inline node's marks ride in its marker here (`EMBED_MARKS`),
        // which the binding drops: that attr aside, the two agree.
        const withoutMarks = (spans: string) => JSON.parse(spans, (key, value) => (key === EMBED_MARKS ? undefined : value))
        if (!math) expect(withoutMarks(normal(toSpans(units)))).toEqual(JSON.parse(normal(pmNodeToSpans(automergeAdapter(editor.schema), doc))))
        else expect(units.filter((unit) => unit.kind === 'b' && unit.type === 'mathInline').every((unit) => unit.kind === 'b' && unit.isEmbed && typeof unit.attrs.tex === 'string')).toBe(true)
        expect(amSize(doc)).toBe(units.length)
        expect(amIndex(doc, doc.content.size)).toBe(units.length)
        // Each position's index is the units of the range before it.
        for (let pos = 0; pos <= doc.content.size; pos += Math.max(1, Math.floor(doc.content.size / 40))) {
            // Inside a formula (one embed) a position is the embed's own index.
            const $pos = doc.resolve(pos)
            if ($pos.parent.type.name === 'mathInline') continue
            expect(amIndex(doc, pos)).toBe(collect(doc, 0, pos).length)
        }
    })
})

// ==============================================================================
// The corpus through the session's path
// ==============================================================================

/** Two edits: a word at the start of the first textblock, one at the end of the last. */
function editTwice(editor: MarkdownEditor): void {
    let first = -1
    let last = -1
    editor.state.doc.descendants((node, pos) => {
        if (node.isTextblock && node.type.name !== 'frontMatter' && !node.type.spec.code) {
            if (first < 0) first = pos + 1
            last = pos + node.nodeSize - 1
        }
        return true
    })
    editor.view.dispatch(editor.state.tr.insertText('Live ', first))
    editor.view.dispatch(editor.state.tr.insertText(' (edited)', editor.state.tr.mapping.map(last) + 'Live '.length))
}

describe('The corpus through a live session', () => {
    it.each(corpus)('%s: loaded, edited in two places, read back as the editor writes it', async (name, text) => {
        // The control in live mode too: a fence named by a file reads no file.
        const control = make(text, { extensions: [AutomergeSchema, LiveMode] }).editor
        const { editor, session } = await open(text, { signer: alice })
        await quiet([editor, control])
        editTwice(control)
        editTwice(editor)
        await quiet([editor, control])
        await session.flush()
        expect(markdown(editor)).toBe(markdown(control))
        const held = markdown(editor, session.read()!)
        // A second session from the saved, signed changes: verified and shown.
        const reopened = await open('', { signer: bob, changes: session.save() })
        expect(reopened.session.rejected).toEqual([])
        expect(markdown(reopened.editor)).toBe(held)
        // No fence read its file while live.
        expect(session.fileReads + reopened.session.fileReads).toBe(0)
        if (LOSSY.has(name)) expect(held).not.toBe(markdown(control))
        else expect(held).toBe(markdown(control))
    })
})

// ==============================================================================
// The edit round
// ==============================================================================

describe('Edits in a live session', () => {
    it('write what the editor writes without it, and the CRDT holds it after each pause', async () => {
        const control = make(EDIT_NOTE, { extensions: [AutomergeSchema] }).editor
        const { editor, session } = await open(EDIT_NOTE, { signer: alice })
        for (const [edit, apply] of EDITS) {
            await apply(control)
            await apply(editor)
            await frames()
            await session.flush()
            expect(markdown(editor), edit).toBe(markdown(control))
            expect(markdown(editor, session.read()!), edit).toBe(markdown(control))
        }
        // One change for the note, then at least one per pause (an edit that
        // ends a word, or a large one, is a change of its own: the flush rule).
        expect(session.save().length).toBeGreaterThanOrEqual(1 + EDITS.length)
        expect(session.save().length).toBeLessThanOrEqual(1 + 2 * EDITS.length)
    })
})

describe('A pause', () => {
    it('ends after the quiet time, at a selection moved without an edit, or when the focus leaves', async () => {
        const { editor, session } = await open('One paragraph.\n\nAnother.', { signer: alice, pause: 300 })
        const changes = () => session.save().length
        expect(changes()).toBe(1)
        // Typing, then quiet: one change for all of it, after the pause.
        for (const [i, ch] of [...'abc'].entries()) editor.view.dispatch(editor.state.tr.insertText(ch, after(editor, 'One paragraph.') + i))
        expect(changes()).toBe(1)
        await waitFor(() => changes() === 2, 2000, 20)
        // Typing, then the caret moved elsewhere: a change at once.
        editor.view.dispatch(editor.state.tr.insertText('d', after(editor, 'abc')))
        editor.commands.setTextSelection(after(editor, 'Another.'))
        expect(changes()).toBe(3)
        // Typing, then the focus leaving the note.
        editor.commands.focus()
        editor.view.dispatch(editor.state.tr.insertText('e', after(editor, 'abcd')))
        editor.view.dom.blur()
        expect(changes()).toBe(4)
    })
})

// ==============================================================================
// Two editors, one note, a MessageChannel
// ==============================================================================

const MERGE_NOTE = ['First paragraph.', '', 'Second paragraph.', '', '```ts', 'const x = 1', '```', '', 'Third paragraph.'].join('\n')

describe('Two editors over a MessageChannel', () => {
    it('converge on concurrent edits in different paragraphs and in one, each character its author\'s', async () => {
        const [toBob, toAlice] = channel()
        const a = await open(MERGE_NOTE, { signer: alice, ports: [toBob] })
        const b = await open('', { signer: bob, join: true, ports: [toAlice] })
        expect(markdown(b.editor)).toBe(MERGE_NOTE)

        const control = make(MERGE_NOTE, { extensions: [AutomergeSchema] }).editor
        const insert = (editor: MarkdownEditor, text: string, at: string, before = false) =>
            editor.view.dispatch(editor.state.tr.insertText(text, after(editor, at) - (before ? at.length : 0)))
        // Different paragraphs, concurrently: neither has seen the other's.
        insert(a.editor, ' Alpha.', 'First paragraph.')
        insert(b.editor, ' Beta.', 'Third paragraph.')
        insert(control, ' Alpha.', 'First paragraph.')
        insert(control, ' Beta.', 'Third paragraph.')
        // One paragraph, both ends.
        insert(a.editor, 'A: ', 'Second paragraph.', true)
        insert(b.editor, ' :B', 'Second paragraph.')
        insert(control, 'A: ', 'Second paragraph.', true)
        insert(control, ' :B', 'Second paragraph.')
        // And in the code block.
        insert(b.editor, ' + 1', 'const x = 1')
        insert(control, ' + 1', 'const x = 1')

        await until([a.session, b.session], () => markdown(a.editor) === markdown(b.editor) && a.session.heads().join() === b.session.heads().join())
        expect(markdown(a.editor)).toBe(markdown(control))
        expect(markdown(b.editor, b.session.read()!)).toBe(markdown(control))

        // Who wrote what, asked of either side.
        for (const session of [a, b]) {
            const at = (text: string) => session.session.authorAt(after(session.editor, text) - 1)
            expect(at('Alpha')?.author).toBe(alice.id)
            expect(at('Beta')?.author).toBe(bob.id)
            expect(at('A:')?.author).toBe(alice.id)
            expect(at(':B')?.author).toBe(bob.id)
            expect(at('+ 1')?.author).toBe(bob.id)
            expect(at('First')?.author).toBe(alice.id)
            expect(at('Beta')?.hash).toMatch(/^[0-9a-f]{64}$/)
        }
        expect(a.session.rejected).toEqual([])
        expect(b.session.rejected).toEqual([])
    })
})

// ==============================================================================
// Signatures: refused, never forwarded
// ==============================================================================

describe('A change without a valid signature', () => {
    it('is refused by the replica it reaches and never reaches a third', async () => {
        // Alice — Bob — Carol: Bob forwards between the two.
        const [ab, ba] = channel()
        const [bc, cb] = channel()
        const [mallory, toBob] = channel()
        const a = await open('A note to forge.', { signer: alice, ports: [ab] })
        const b = await open('', { signer: bob, join: true, ports: [ba, bc, toBob] })
        const c = await open('', { signer: carol, join: true, ports: [cb] })
        expect(markdown(c.editor)).toBe('A note to forge.')

        // Mallory's changes, on Alice's history: one signed by another key
        // than its author's, one by Alice's actor (impersonated, no author
        // of its own) signed by Mallory, one unsigned.
        const evil = await ed25519Signer()
        const history = A.applyChanges(A.init<any>(), a.session.save().map((change) => change.bytes))[0]
        const forge = (author: string | undefined, text: string, actor?: string) => {
            const base = A.clone(history, { ...(author ? { author } : {}), ...(actor ? { actor } : {}) } as any)
            const doc = A.change(base, (d: any) => A.splice(d, ['text'], 2, 0, text))
            const bytes = A.getLastLocalChange(doc)!
            return { bytes, hash: A.decodeChange(bytes).hash }
        }
        const wrongKey = forge(evil.id, 'FORGED ')
        const impersonated = forge(undefined, 'ALICE? ', A.decodeChange(a.session.save()[0].bytes).actor)
        const unsigned = forge(evil.id, 'UNSIGNED ')
        const sign = async (signer: Signer, hash: string) => signer.sign(new Uint8Array(hash.match(/../g)!.map((pair) => parseInt(pair, 16))))
        mallory.postMessage({
            v: 1,
            doc: 'note',
            t: 'changes',
            changes: [
                { bytes: wrongKey.bytes, signature: await sign(bob, wrongKey.hash) },
                { bytes: impersonated.bytes, signature: await sign(evil, impersonated.hash) },
                { bytes: unsigned.bytes, signature: null },
            ],
        })
        // And a real edit of Alice's, which must still get through.
        a.editor.view.dispatch(a.editor.state.tr.insertText(' Real.', after(a.editor, 'forge.')))

        await until([a.session, b.session, c.session], () => markdown(c.editor).includes('Real.') && b.session.rejected.length === 3)
        expect(b.session.rejected.map((r) => r.hash).sort()).toEqual([wrongKey.hash, impersonated.hash, unsigned.hash].sort())
        expect(b.session.rejected.map((r) => r.reason).sort()).toEqual(['not verified: its signature, or its author\'s rights', 'not verified: its signature, or its author\'s rights', 'unsigned'])
        for (const session of [b, c]) {
            expect(markdown(session.editor)).toBe('A note to forge. Real.')
            expect(session.session.save().map((change) => A.decodeChange(change.bytes).hash)).not.toContain(wrongKey.hash)
        }
        // Carol never saw them at all.
        expect(c.session.rejected).toEqual([])
    })
})

// ==============================================================================
// What a peer may send, and a schema the adapter refuses
// ==============================================================================

describe('The adapter on what it cannot read', () => {
    it('keeps a peer\'s mark whose value is not JSON as an unknown mark, and does not crash', async () => {
        const [toBob, toAlice] = channel()
        const a = await open('Plain words here.', { signer: alice, ports: [toBob] })
        const b = await open('', { signer: bob, join: true, ports: [toAlice] })
        // Carol's change, properly signed, marks a word as a link whose value is no JSON.
        const history = A.applyChanges(A.init<any>(), a.session.save().map((change) => change.bytes))[0]
        const doc = A.change(A.clone(history, { author: carol.id } as any), (d: any) => A.mark(d, ['text'], { start: 7, end: 12, expand: 'none' }, 'link', 'not json'))
        const bytes = A.getLastLocalChange(doc)!
        const hash = A.decodeChange(bytes).hash
        const signature = await carol.sign(new Uint8Array(hash.match(/../g)!.map((pair) => parseInt(pair, 16))))
        const [mallory, toB] = channel()
        b.session.connect(toB)
        mallory.postMessage({ v: 1, doc: 'note', t: 'changes', changes: [{ bytes, signature }] })
        await until([b.session], () => b.session.heads().includes(hash))
        expect(b.session.rejected).toEqual([])
        let marks: string[] = []
        b.editor.state.doc.descendants((node) => {
            if (node.isText && node.text!.includes('words')) marks = node.marks.map((mark) => mark.type.name)
            return true
        })
        expect(marks).toEqual(['unknownMark'])
        // An edit elsewhere leaves the unknown mark as it came.
        b.editor.view.dispatch(b.editor.state.tr.insertText('!', after(b.editor, 'here.')))
        await b.session.flush()
        const crdt = (b.session as any).doc
        expect(A.marksAt(crdt, ['text'], 8)).toMatchObject({ link: 'not json' })
    })

    it('refuses, when it is made, an inline node with content it does not know to lose', () => {
        const InlineBox = TiptapNode.create({ name: 'inlineBox', group: 'inline', inline: true, content: 'text*', renderHTML: () => ['span', 0] })
        const { editor } = make('Text.', { extensions: [AutomergeSchema, InlineBox] })
        expect(() => automergeAdapter(editor.schema)).toThrow(/inlineBox is an inline node with content/)
    })
})

// ==============================================================================
// The critique's cases: actors bound to authors, a wedge, roots, peers
// ==============================================================================

/** A session's history as an Automerge document of the test's own. */
const historyOf = (session: LiveSession) => A.applyChanges(A.init<any>(), session.save().map((change) => change.bytes))[0]
/** The last change of a document, signed by `signer` (or not at all). */
async function lastChange(doc: A.Doc<any>, signer: Signer | null) {
    const bytes = A.getLastLocalChange(doc)!
    const hash = A.decodeChange(bytes).hash
    const signature = signer ? await signer.sign(new Uint8Array(hash.match(/../g)!.map((pair) => parseInt(pair, 16)))) : null
    return { bytes, hash, signature }
}
const post = (port: LivePort, changes: { bytes: Uint8Array; signature: Uint8Array | null }[], doc = 'note') =>
    port.postMessage({ v: 1, doc, t: 'changes', changes: changes.map(({ bytes, signature }) => ({ bytes, signature })) })

/** A port whose outgoing messages a test can watch, or drop. */
function watched(port: LivePort, drop: (message: any) => boolean = () => false): LivePort & { sent: any[] } {
    const sent: any[] = []
    return {
        sent,
        postMessage: (message: any) => {
            sent.push(message)
            if (!drop(message)) port.postMessage(message)
        },
        addEventListener: (type, listener) => port.addEventListener(type, listener),
        removeEventListener: (type, listener) => port.removeEventListener?.(type, listener),
        start: () => port.start?.(),
    }
}

describe('Actors and authors', () => {
    it('refuses a change naming another author on a bound actor, and one that will not apply, and carries on', async () => {
        const [toBob, toAlice] = channel()
        const [mallory, toB] = channel()
        const a = await open('A note.', { signer: alice, ports: [toBob] })
        const b = await open('', { signer: bob, join: true, ports: [toAlice, toB] })
        const aliceActor = A.decodeChange(a.session.save()[0].bytes).actor
        // A change rewritten onto Alice's actor as its second (Automerge's
        // own API gives a fresh actor to a clone with another author, so
        // the bytes are made by hand, as an attacker would).
        const onAlicesActor = async (text: string, author: string, signer: Signer) => {
            const made = A.decodeChange(A.getLastLocalChange(A.change(A.clone(historyOf(a.session)), (d: any) => A.splice(d, ['text'], 2, 0, text)))!)
            const { hash: _hash, ...rest } = JSON.parse(JSON.stringify(made).split(made.actor).join(aliceActor))
            // The author travels in the change's extra bytes: a tag (1), a
            // length (32), the key.
            const key = author.match(/../g)!.map((pair) => parseInt(pair, 16))
            const bytes = A.encodeChange({ ...rest, actor: aliceActor, seq: 2, author, extra_bytes: [1, 32, ...key] } as any)
            const hash = A.decodeChange(bytes).hash
            return { bytes, hash, signature: await signer.sign(new Uint8Array(hash.match(/../g)!.map((pair) => parseInt(pair, 16)))) }
        }
        // An author of Mallory's on Alice's actor, signed by Mallory.
        const evil = await ed25519Signer()
        const otherAuthor = await onAlicesActor('EVIL ', evil.id, evil)
        // Alice's author named again on her second change, signed with her
        // key: it verifies, and Automerge will not take a second author
        // assignment.
        const duplicate = await onAlicesActor('TWICE ', alice.id, alice)
        post(mallory, [otherAuthor, duplicate])
        await until([b.session], () => b.session.rejected.length === 2)
        expect(b.session.rejected.find((r) => r.hash === otherAuthor.hash)).toMatchObject({ author: evil.id, reason: 'its author is not the one its actor is bound to' })
        expect(b.session.rejected.find((r) => r.hash === duplicate.hash)?.reason).toMatch(/^does not apply: /)
        // Alice's next real change still crosses.
        a.editor.view.dispatch(a.editor.state.tr.insertText(' Real.', after(a.editor, 'A note.')))
        await until([a.session, b.session], () => markdown(b.editor) === 'A note. Real.')
    })
})

describe('A root replaced', () => {
    it('is read again whole, and the editor goes on', async () => {
        const [toBob, toAlice] = channel()
        const [mallory, toB] = channel()
        const a = await open('The old note.', { signer: alice, ports: [toBob] })
        const b = await open('', { signer: bob, join: true, ports: [toAlice, toB] })
        const replaced = await lastChange(A.change(A.clone(historyOf(a.session), { author: carol.id } as any), (d: any) => {
            d.text = ''
            A.splitBlock(d, ['text'], 0, { type: new A.ImmutableString('paragraph'), parents: [], attrs: {} })
            A.splice(d, ['text'], 1, 0, 'A new root.')
        }), carol)
        post(mallory, [replaced])
        await until([b.session], () => markdown(b.editor) === 'A new root.')
        b.editor.view.dispatch(b.editor.state.tr.insertText(' Typed after.', after(b.editor, 'A new root.')))
        await until([a.session, b.session], () => markdown(a.editor) === 'A new root. Typed after.')
        expect(markdown(b.editor, b.session.read()!)).toBe('A new root. Typed after.')
        expect(b.session.authorAt(after(b.editor, 'A new') - 1)?.author).toBe(carol.id)
        expect(b.session.authorAt(after(b.editor, 'Typed') - 1)?.author).toBe(bob.id)
    })

    it('two first openers: one root wins on both, the other adopts it, and editing goes on', async () => {
        const [one, two] = channel()
        const a = await open('Opened here.', { signer: alice, ports: [one] })
        const b = await open('Opened there.', { signer: bob, ports: [two] })
        await until([a.session, b.session], () => a.session.heads().join() === b.session.heads().join() && markdown(a.editor) === markdown(b.editor))
        const shown = markdown(a.editor)
        expect(['Opened here.', 'Opened there.']).toContain(shown)
        b.editor.view.dispatch(b.editor.state.tr.insertText(' More.', after(b.editor, shown)))
        await until([a.session, b.session], () => markdown(a.editor) === `${shown} More.` && markdown(b.editor) === `${shown} More.`)
        expect(a.session.rejected).toEqual([])
        expect(b.session.rejected).toEqual([])
    })
})

describe('Authorship as a tint reads it', () => {
    it('gives runs of characters by change, and moves a moved block\'s authorship to the mover', async () => {
        const [toBob, toAlice] = channel()
        const a = await open('First by Alice.\n\nSecond by Alice.', { signer: alice, ports: [toBob] })
        const b = await open('', { signer: bob, join: true, ports: [toAlice] })
        b.editor.view.dispatch(b.editor.state.tr.insertText(' Bob too.', after(b.editor, 'First by Alice.')))
        await until([a.session, b.session], () => markdown(a.editor).includes('Bob too.'))
        const paragraph = a.editor.state.doc.firstChild!
        const runs = a.session.authorsBetween(1, 1 + paragraph.content.size)
        expect(runs.map((run) => [a.editor.state.doc.textBetween(run.from, run.to), run.author])).toEqual([['First by Alice.', alice.id], [' Bob too.', bob.id]])
        expect(runs.every((run) => run.time > 0)).toBe(true)
        // Bob moves the second paragraph above the first: a deletion and an
        // insertion, so its characters are the mover's now (acceptable:
        // Automerge has no move for text; the note says so).
        const doc = b.editor.state.doc
        const second = doc.child(1)
        const tr = b.editor.state.tr.delete(doc.child(0).nodeSize, doc.content.size).insert(0, second)
        b.editor.view.dispatch(tr)
        await until([a.session, b.session], () => markdown(a.editor).startsWith('Second by Alice.'))
        expect(a.session.authorAt(after(a.editor, 'Second') - 1)?.author).toBe(bob.id)
    })
})

describe('Authorship after many changes', () => {
    it('is read from an index, not by decoding the history', async () => {
        const { editor, session } = await open('Many.', { signer: alice })
        for (let i = 0; i < 200; i++) {
            editor.view.dispatch(editor.state.tr.insertText('x', editor.state.doc.content.size - 1))
            await session.flush()
        }
        const start = performance.now()
        for (let i = 0; i < 100; i++) session.authorAt(2)
        const ms = (performance.now() - start) / 100
        expect(session.authorAt(2)?.author).toBe(alice.id)
        expect(ms).toBeLessThan(1)
    })
})

describe('Peers that lose, share and overflow', () => {
    it('asks again for a change lost on the way', async () => {
        const [toBob, toAlice] = channel()
        let dropped = 0
        // The first change Alice sends after the join is lost.
        const lossy = watched(toBob, (message) => {
            if (dropped > 0 || message.t !== 'changes' || !message.changes.some((c: any) => A.decodeChange(c.bytes).seq === 2)) return false
            dropped++
            return true
        })
        const a = await open('One.', { signer: alice, ports: [lossy] })
        const b = await open('', { signer: bob, join: true, ports: [toAlice] })
        a.editor.view.dispatch(a.editor.state.tr.insertText(' Two.', after(a.editor, 'One.')))
        await a.session.flush()
        a.editor.view.dispatch(a.editor.state.tr.insertText(' Three.', after(a.editor, 'Two.')))
        await until([a.session, b.session], () => markdown(b.editor) === 'One. Two. Three.')
        expect(dropped).toBe(1)
        // Bob asked for it (a `need`), and Alice sent it again.
        expect(lossy.sent.filter((message) => message.t === 'changes' && message.changes.some((c: any) => A.decodeChange(c.bytes).seq === 2)).length).toBeGreaterThan(1)
        expect(b.session.rejected).toEqual([])
    })

    it('joins in parts no larger than the chunk', async () => {
        // Alice's session answers in parts of at most 600 bytes of changes.
        const a = await open('Start.', { signer: alice, chunkBytes: 600 })
        for (let i = 0; i < 12; i++) {
            a.editor.view.dispatch(a.editor.state.tr.insertText(` Word ${i}.`, a.editor.state.doc.content.size - 1))
            await a.session.flush()
        }
        await a.session.settled()
        const [toBob, toAlice] = channel()
        const watching = watched(toBob)
        a.session.connect(watching)
        const b = await open('', { signer: bob, join: true, ports: [toAlice] })
        await until([a.session, b.session], () => markdown(b.editor) === markdown(a.editor))
        const parts = watching.sent.filter((message) => message.t === 'changes')
        expect(parts.length).toBeGreaterThan(1)
        for (const part of parts) {
            const size = part.changes.reduce((n: number, change: any) => n + change.bytes.byteLength, 0)
            expect(size <= 600 || part.changes.length === 1).toBe(true)
        }
        expect(watching.sent.every((message) => message.v === 1 && message.doc === 'note')).toBe(true)
    })

    it('keeps two notes apart on one port', async () => {
        const [p1, p2] = channel()
        const one = await open('Note one.', { signer: alice, id: 'one', ports: [p1] })
        const two = await open('Note two.', { signer: alice, id: 'two', ports: [p1] })
        const oneThere = await open('', { signer: bob, id: 'one', join: true, ports: [p2] })
        const twoThere = await open('', { signer: bob, id: 'two', join: true, ports: [p2] })
        await until([one.session, two.session, oneThere.session, twoThere.session], () => markdown(oneThere.editor) === 'Note one.' && markdown(twoThere.editor) === 'Note two.')
        expect([one, two, oneThere, twoThere].flatMap((x) => x.session.rejected)).toEqual([])
    })

    it('holds at most `maxHeld` changes, dropping the oldest', async () => {
        const a = await open('Held.', { signer: alice, maxHeld: 3 })
        // Five changes of Bob's on a history Alice never saw: they wait for
        // their dependencies, and two are dropped.
        let doc = A.init<any>({ author: bob.id } as any)
        doc = A.change(doc, (d: any) => { d.text = 'x' })
        const [mallory, toA] = channel()
        a.session.connect(toA)
        const changes = []
        for (let i = 0; i < 5; i++) {
            doc = A.change(doc, (d: any) => A.splice(d, ['text'], 0, 0, String(i)))
            changes.push(await lastChange(doc, bob))
        }
        post(mallory, changes)
        await until([a.session], () => a.session.rejected.length === 2)
        expect(a.session.rejected.every((r) => r.reason === 'dropped: more than 3 changes held')).toBe(true)
        expect(markdown(a.editor)).toBe('Held.')
    })

    it('gives the verifier the change itself: deps, message and time', async () => {
        const seen: A.DecodedChange[] = []
        const [toBob, toAlice] = channel()
        const a = await open('Judged.', { signer: alice, ports: [toBob], message: () => 'auth:head-7' })
        const b = await open('', {
            signer: bob, join: true, ports: [toAlice],
            verify: async (author, hash, signature, change) => {
                seen.push(change)
                return verifyEd25519(author, hash, signature, change)
            },
        })
        await until([a.session, b.session], () => markdown(b.editor) === 'Judged.')
        expect(seen[0]).toMatchObject({ message: 'auth:head-7', deps: [] })
        expect(seen[0].time).toBeGreaterThan(0)
    })
})

describe('Fences named by a file in a live note', () => {
    it('read no file on any replica, so no replica rewrites them', async () => {
        const text = corpusText('code')
        const [toBob, toAlice] = channel()
        const a = await open(text, { signer: alice, ports: [toBob] })
        const b = await open('', { signer: bob, join: true, ports: [toAlice] })
        await quiet([a.editor, b.editor])
        await until([a.session, b.session], () => a.session.heads().join() === b.session.heads().join())
        // The bodies as the note has them (no filesystem behind them, which
        // out of live mode empties them), the same on both, one change only.
        expect(markdown(a.editor)).toBe(text)
        expect(markdown(b.editor)).toBe(text)
        expect(a.session.save().length).toBe(1)
        expect(a.session.fileReads + b.session.fileReads).toBe(0)
    })
})

describe('What Markdown would lose', () => {
    it('is not saved: a newer peer\'s block keeps the note from being written', async () => {
        const fs = memoryVfs({ 'n.md': 'Saved as it was.' })
        const session = liveSession({ signer: alice })
        const { editor } = make('Saved as it was.', { extensions: [session.extension], fs: { fs, filepath: 'n.md', autoSave: false } })
        await frames(3)
        await waitFor(() => session.ready, 3000)
        const [mallory, toA] = channel()
        session.connect(toA)
        const future = await lastChange(A.change(A.clone(historyOf(session), { author: carol.id } as any), (d: any) => {
            A.splitBlock(d, ['text'], 0, { type: new A.ImmutableString('futureBlock'), parents: [], attrs: {} })
            A.splice(d, ['text'], 1, 0, 'From the future.')
        }), carol)
        post(mallory, [future])
        await until([session], () => unknownContent(editor.state.doc) > 0)
        expect((editor.storage as any).liveSession.canSave()).toBe(false)
        await (editor.storage as any).persistence.save()
        const saved: unknown = await fs.readFile('n.md')
        expect(typeof saved === 'string' ? saved : new TextDecoder().decode(saved as Uint8Array)).toBe('Saved as it was.')
    })
})

describe('Inline math in a live note', () => {
    it('stays one formula when a peer edits beside it, on every replica and in the CRDT', async () => {
        const note = 'Euler: $e^{i\\pi} + 1 = 0$, and more after it.\n\nThe next paragraph.'
        const [toBob, toAlice] = channel()
        const a = await open(note, { signer: alice, ports: [toBob] })
        const b = await open('', { signer: bob, join: true, ports: [toAlice] })
        const control = make(note, { extensions: [AutomergeSchema] }).editor
        expect(markdown(b.editor)).toBe(note)
        for (const editor of [b.editor, control]) editor.view.dispatch(editor.state.tr.insertText(' Edited.', after(editor, 'more after it.')))
        for (const editor of [a.editor, control]) editor.view.dispatch(editor.state.tr.insertText(' Too.', after(editor, 'next paragraph.')))
        // An edit inside the formula: the formula is replaced whole.
        const inside = (editor: MarkdownEditor) => editor.view.dispatch(editor.state.tr.insertText('x', after(editor, 'e^{i\\pi}')))
        inside(a.editor)
        inside(control)
        await until([a.session, b.session], () => markdown(a.editor) === markdown(b.editor) && a.session.heads().join() === b.session.heads().join())
        expect(markdown(a.editor)).toBe(markdown(control))
        expect(markdown(b.editor, b.session.read()!)).toBe(markdown(control))
    })
})

// ==============================================================================
// What a keystroke costs
// ==============================================================================

describe('A keystroke in a live session', () => {
    const results: Record<string, unknown>[] = []

    it.each([1, 2, 4])('in a note of %i kitchen sinks: under the gate', async (copies) => {
        const sink = corpusText('kitchen-sink')
        const body = sink.slice(sink.indexOf('# Heading one'))
        const text = [sink, ...Array.from({ length: copies - 1 }, () => body)].join('\n\n')
        const [toBob, toAlice] = channel()
        const a = await open(text, { signer: alice, ports: [toBob], pause: 60_000 })
        const b = await open('', { signer: bob, join: true, ports: [toAlice] })
        // Settled before timing: the file fences' own edits on mount synced.
        await until([a.session, b.session], () => a.session.heads().join() === b.session.heads().join() && markdown(b.editor) === markdown(a.editor, a.session.read()!))
        const times: number[] = []
        for (let i = 0; i < 20; i++) {
            const start = performance.now()
            a.editor.view.dispatch(a.editor.state.tr.insertText('x', after(a.editor, 'A body.')))
            times.push(performance.now() - start)
        }
        times.sort((x, y) => x - y)
        // The pause: the twenty keystrokes become one change.
        const start = performance.now()
        void a.session.flush()
        const flushMs = performance.now() - start
        // The peer: the change verified, applied, shown.
        const sent = performance.now()
        await until([b.session], () => markdown(b.editor).includes('A body.xxxxxxxxxxxxxxxxxxxx'))
        const remoteMs = performance.now() - sent
        const peer = { ...b.session.timings }
        await until([a.session, b.session], () => a.session.heads().join() === b.session.heads().join())
        results.push({ copies, lines: text.split('\n').length, keystrokeMedianMs: times[10], keystrokeMaxMs: times[19], pauseMs: flushMs, peerMs: remoteMs, peer })
        await commands.writeFile('tmp/bakeoff/sync-keystrokes.json', JSON.stringify(results, null, 2))
        expect(times[10]).toBeLessThan(10)
        // The peer shows what the CRDT holds (the kitchen sink's inline
        // math and bold wikilinks are the adapter's known losses).
        expect(markdown(b.editor)).toBe(markdown(a.editor, a.session.read()!))
    })
})

describe('The flush rule', () => {
    it('makes a change when a word ends, after maxWait, and at maxOps, besides the pause', async () => {
        const { editor, session } = await open('One paragraph.\n\nAnother.', { signer: alice, pause: 60_000, maxWait: 400, boundaryGap: 0, maxOps: 64 })
        const changes = () => session.save().length
        const type = (ch: string) => editor.view.dispatch(editor.state.tr.insertText(ch, after(editor, 'One paragraph.') + typed.length))
        let typed = ''
        // Letters: no change yet (the pause is a minute away).
        for (const ch of 'word') {
            type(ch)
            typed += ch
        }
        expect(changes()).toBe(1)
        // A space ends the word: a change at once.
        type(' ')
        typed += ' '
        expect(changes()).toBe(2)
        // A run with no boundary: a change after maxWait.
        type('x')
        typed += 'x'
        expect(changes()).toBe(2)
        await waitFor(() => changes() === 3, 2000, 20)
        // A paste of 64 characters or more: at once.
        editor.view.dispatch(editor.state.tr.insertText('y'.repeat(80), after(editor, 'Another.')))
        expect(changes()).toBe(4)
    })
})

describe('A cursor', () => {
    it('is placed in the note as it is, typing here not yet a change (6c)', async () => {
        const { editor, session } = await open('One paragraph.\n\nAnother one.', { signer: alice, pause: 60_000, maxWait: 60_000, boundaryGap: 60_000 })
        const at = after(editor, 'Another')
        const cursor = session.cursorAt(at)!
        expect(session.positionOf(cursor)).toBe(at)
        // Typed before it, and after it, not yet a change.
        editor.view.dispatch(editor.state.tr.insertText('XYZ', after(editor, 'One')))
        expect(session.save().length).toBe(1)
        expect(session.positionOf(cursor)).toBe(after(editor, 'Another'))
        editor.view.dispatch(editor.state.tr.insertText('!', after(editor, 'Another one.')))
        expect(session.positionOf(cursor)).toBe(after(editor, 'Another'))
        // Typed right where it stands: it stays before what was typed.
        const here = after(editor, 'Another')
        editor.view.dispatch(editor.state.tr.insertText('QQ', here))
        expect(session.positionOf(cursor)).toBe(here)
        await session.flush()
        expect(session.positionOf(cursor)).toBe(here)
    })
})


describe('A fence inserted just before a fence of its kind', () => {
    // The acceptance pass: a fence pasted after a list, just before the
    // other side's fence, arrived split (`const from` | `Host = 2`) and the
    // views never converged. The diff of the region read back started
    // inside the old fence, at the two texts' common prefix.
    for (const order of ['the sharer inserts', 'the joiner inserts'] as const) {
        it(`reaches the other side whole (${order})`, async () => {
            const NOTE = '# T\n\n1. one\n2. two\n\n```ts\nconst fromPeer = 1\n```'
            const [toBob, toAlice] = channel()
            const a = await open(NOTE, { signer: alice, ports: [toBob] })
            const b = await open('', { signer: bob, join: true, ports: [toAlice] })
            await quiet([a.editor, b.editor])
            const [writer, reader] = order === 'the sharer inserts' ? [a, b] : [b, a]
            let fence: { pos: number; node: PMNode } | null = null
            writer.editor.state.doc.forEach((node, offset) => {
                if (node.type.name === 'ezcodeBlock' && !fence) fence = { pos: offset, node }
            })
            const { pos, node } = fence!
            // Same kind, same attrs: only the text differs, after a common prefix.
            writer.editor.view.dispatch(writer.editor.state.tr.insert(pos, node.type.create(node.attrs, writer.editor.schema.text('const fromHost = 2'))))
            await until([a.session, b.session], () => a.session.heads().join() === b.session.heads().join() && markdown(reader.editor).includes('fromHost'))
            expect(markdown(reader.editor)).toBe(markdown(writer.editor))
            expect(markdown(reader.editor)).toContain('```ts\nconst fromHost = 2\n```\n\n```ts\nconst fromPeer = 1\n```')
            expect(markdown(reader.editor, reader.session.read()!)).toBe(markdown(writer.editor))
        })
    }
})
