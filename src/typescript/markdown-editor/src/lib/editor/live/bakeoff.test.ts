// SPDX-License-Identifier: AGPL-3.0-only
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { commands } from 'vitest/browser'
import * as A from '@automerge/automerge/slim'
import { AUTOMERGE_LOSES, corpus, editRound, initAutomerge, make, markdown, measure, mergeRound } from '../../../test/live/bakeoff'
import { AutomergeSchema } from './automerge-adapter'

/**
 * The live-mode bake-off's assertions (docs/agent-2026-10-26/a-bakeoff.md)
 * for the chosen binding, Automerge through `automerge-adapter.ts`: the
 * corpus round trip (§3.2's "a round trip of the corpus through the
 * adapter is byte-identical", with the known losses asserted lost so a
 * fix shows), the edit round with the published binding's plugin, two
 * editors merging, and what Automerge's changes give §3.2. The other
 * bindings, the timings and the profile are `bakeoff-measure.test.ts`,
 * run with `BAKEOFF_MEASURE=1`.
 */

beforeAll(initAutomerge)

describe('The corpus', () => {
    it.each(corpus)('%s round-trips through the editor byte for byte', (_name, text) => {
        const { editor } = make(text, { extensions: [AutomergeSchema] })
        expect(markdown(editor)).toBe(text)
    })
})

describe('The corpus through the Automerge adapter', () => {
    it.each(corpus)('%s comes back as written, or loses only what is known', (name, text) => {
        const result = measure('automerge', name, text)
        expect(result.error).toBeUndefined()
        expect(result.identical, AUTOMERGE_LOSES[name] ?? 'byte-identical').toBe(!(name in AUTOMERGE_LOSES))
    })
})

describe('The published binding\'s plugin, with the adapter', () => {
    it('writes what the editor writes without it, edit after edit, and the CRDT holds it', async () => {
        for (const step of await editRound('automerge')) expect(step, String(step.edit)).toMatchObject({ editorMatches: true, crdtMatches: true })
    })

    it('converges, two editors on two replicas, on concurrent edits', async () => {
        for (const result of await mergeRound('automerge')) expect(result, String(result.round)).toMatchObject({ converged: true, asExpected: true, crdtsAgree: true })
    })
})

// ==============================================================================
// §3.2's unit: what each CRDT gives for a signed, causally placed change
// ==============================================================================

// Not the bindings: the CRDTs under them. For each, one change made by an
// author with a message, then a suggestion (a change on another replica)
// and its acceptance (a contributor's change after it), recording what a
// verifier can read: an id, a content hash, the dependencies, the author,
// the message, the bytes a signature would cover, and who wrote a
// character.

const sha256 = async (bytes: Uint8Array) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource)), (b) => b.toString(16).padStart(2, '0')).join('')
const probes: Record<string, unknown> = {}

describe('Changes as §3.2 needs them', () => {
    afterAll(async () => {
        await commands.writeFile('tmp/bakeoff/changes-automerge.json', JSON.stringify(probes, null, 2))
    })

    it('Automerge: a change is bytes with a hash over them, deps by hash, an author and a message', async () => {
        let owner = A.change(A.init<{ text: string }>({ author: 'aa'.repeat(32) } as any), { message: 'auth:head-1' }, (d) => { d.text = 'Hello' })
        const bytes = A.getLastLocalChange(owner)!
        const change = A.decodeChange(bytes)
        // The suggestion: a commenter's change on their own replica.
        // `load` takes no author (3.5.0 reads only the actor from its
        // options); `clone` does.
        let commenter = A.clone(A.load<{ text: string }>(A.save(owner)), { author: 'bb'.repeat(32) } as any)
        commenter = A.change(commenter, { message: 'auth:head-1' }, (d) => A.splice(d, ['text'], 5, 0, ', world'))
        const suggestion = A.decodeChange(A.getLastLocalChange(commenter)!)
        // Held beside the document: the owner's document does not have it.
        const held = A.getHeads(owner).includes(suggestion.hash)
        // Accepted: merged, then a change of the owner's depending on it.
        owner = A.merge(owner, commenter)
        owner = A.emptyChange(owner, { message: 'accept' })
        const acceptance = A.decodeChange(A.getLastLocalChange(owner)!)
        // A second change of the same actor: Automerge writes `author` on an
        // actor's first change only; later ones are the actor's by mapping.
        owner = A.change(owner, { message: 'auth:head-1' }, (d) => A.splice(d, ['text'], 0, 0, '> '))
        const second = A.decodeChange(A.getLastLocalChange(owner)!)
        // A change's bytes are the same after a save and a load, so a
        // signature table keyed by hash stays valid for a saved document.
        const reloaded = A.getAllChanges(A.load(A.save(owner)))
        const original = A.getAllChanges(owner)
        const bytesSurviveSave = reloaded.length === original.length && original.every((bytes, i) => bytes.length === reloaded[i].length && bytes.every((b, k) => b === reloaded[i][k]))
        probes.automerge = {
            secondChangeAuthor: second.author ?? null,
            authorForActor: A.getAuthorForActor(owner, second.actor),
            bytesSurviveSave,
            changeBytes: bytes.byteLength,
            hash: change.hash,
            hashIsSha256OfTheBytes: (await sha256(bytes)) === change.hash,
            // The chunk after the 4-byte magic and 4-byte checksum.
            hashIsSha256OfTheChunk: (await sha256(bytes.slice(8))) === change.hash,
            suggestionAuthor: suggestion.author,
            deps: change.deps,
            actor: change.actor,
            author: change.author,
            message: change.message,
            time: change.time,
            suggestionInOwnerBeforeAccept: held,
            acceptanceDependsOnSuggestion: acceptance.deps.includes(suggestion.hash),
            suggestionAuthorAfterAccept: A.getAllChanges(owner).map(A.decodeChange).find((c) => c.hash === suggestion.hash)?.author ?? null,
            text: owner.text,
        }
        expect(acceptance.deps).toContain(suggestion.hash)
        expect(second.author ?? null).toBeNull()
        expect(bytesSurviveSave).toBe(true)
    })

})
