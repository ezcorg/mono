// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it } from 'vitest'
import { VersionLog, isHidden, toBase64, versionId, memoryNetwork, memoryVfs, normalizePath, peer, restoreSnapshot, serveSync, takeSnapshot, walk, RefusedError, type VfsInterface } from '@joinezco/storage'
import { Vault } from '../vault.js'
import { covered, createShare, inFolderEntry, followShare, importShare, joinShare, openShare, replicateShare, shareChannel, shareCommentFolder, shareLink, verifyMetadata, type Share } from './share.js'
import { AuthLog, makeCoverage, makeGrant } from './auth.js'
import { parseShareLink } from './link.js'
import { deriveSecrets, deviceKey, publicIdOf, decodeKey } from './keys.js'

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])

const NOTES: Record<string, string | Uint8Array> = {
    'notes/plan.md': '# Plan\n\nShip it.\n\n![[diagram.png]]\n\n![[Details]]\n\nSee [[Other]].\n',
    'notes/Details.md': 'Details, transcluded.\n',
    'notes/Other.md': '# Other\n\n![[other.png]]\n',
    'diagram.png': PNG,
    'other.png': PNG.slice(1),
    'comments/notes/plan/theo 2026-10-01 10.00.md': '![[plan#:~:text=Ship%20it]]\n\nWhich release?\n',
    'journal.md': 'Today I read [[plan]].\n',
    'private.md': 'Nobody else’s.\n',
}

const closers: (() => void)[] = []
afterEach(() => {
    while (closers.length) closers.pop()!()
})

async function files(fs: VfsInterface): Promise<string[]> {
    const out: string[] = []
    for await (const rooted of walk(fs, '/')) {
        const path = normalizePath(rooted)
        if (!isHidden(path)) out.push(path)
    }
    return out.sort()
}

async function waitFor(check: () => Promise<boolean>, timeout = 3000): Promise<void> {
    const start = Date.now()
    while (!(await check().catch(() => false))) {
        if (Date.now() - start > timeout) throw new Error('timed out waiting')
        await new Promise((resolve) => setTimeout(resolve, 5))
    }
}

/** A sharer: a vault whose log signs as their device, and a share of the plan. */
async function sharer(options: Partial<Parameters<typeof createShare>[1]> = {}) {
    const device = deviceKey()
    const vault = await Vault.open(memoryVfs(NOTES), { versions: { signer: device.signer } })
    const share = await createShare(vault, { entry: 'notes/plan.md', title: 'Plan', store: memoryVfs(), device, follow: false, ...options })
    closers.push(() => {
        share.close()
        vault.close()
    })
    return { device, vault, share }
}

/** A network, and `share` served on it at its device key's address. */
function serve(share: Share, network = memoryNetwork()) {
    const transport = network.transport(share.device.id)
    const replication = replicateShare(share, transport)
    closers.push(() => {
        replication.close()
        transport.close()
    })
    return { network, transport, replication, address: transport.address }
}

/** Someone joining by `link` over `network`, replicating with its peers. */
async function joiner(link: string, network: ReturnType<typeof memoryNetwork>, _name: string) {
    const device = deviceKey()
    const transport = network.transport(device.id)
    const share = await joinShare(link, { store: memoryVfs(), device, transport })
    const errors: unknown[] = []
    const replication = replicateShare(share, transport, { peers: parseShareLink(link)!.peers, onError: (e) => errors.push(e) })
    closers.push(() => {
        replication.close()
        transport.close()
    })
    return { share, transport, replication, errors }
}

describe('A share’s closure', () => {
    it('holds the note, what it embeds and the comments about it, and nothing else', async () => {
        const { share } = await sharer()
        expect(await files(share.store)).toEqual(['comments/notes/plan/theo 2026-10-01 10.00.md', 'diagram.png', 'notes/Details.md', 'notes/plan.md'])
        expect(await share.store.readBytes('diagram.png')).toEqual(PNG)
        expect(share.metadata.paths).toContain('comments/notes/plan/')
    })

    it('takes a doodle’s file as embedded: the note’s picture, drawn in it', async () => {
        const device = deviceKey()
        const sketch = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 480" data-doodle="1">\n</svg>\n'
        const vault = await Vault.open(memoryVfs({ ...NOTES, 'notes/plan.md': `# Plan\n\n\`\`\`doodle attachments/plan-doodle-a1.svg\n${sketch}\`\`\`\n`, 'attachments/plan-doodle-a1.svg': sketch, 'attachments/other.svg': sketch }), { versions: { signer: device.signer } })
        const share = await createShare(vault, { entry: 'notes/plan.md', store: memoryVfs(), device, follow: false })
        closers.push(() => {
            share.close()
            vault.close()
        })
        expect(share.metadata.paths).toContain('attachments/plan-doodle-a1.svg')
        expect(await share.store.readFile('attachments/plan-doodle-a1.svg')).toBe(sketch)
        expect(await files(share.store)).not.toContain('attachments/other.svg')
    })

    it('takes nothing but an .svg for a doodle fence: one naming a private note leaves it out', async () => {
        const device = deviceKey()
        const vault = await Vault.open(memoryVfs({ ...NOTES, 'notes/plan.md': '# Plan\n\n```doodle private.md\n```\n\n```doodle .vault/x.svg\n```\n' }), { versions: { signer: device.signer } })
        const share = await createShare(vault, { entry: 'notes/plan.md', store: memoryVfs(), device, follow: false })
        closers.push(() => {
            share.close()
            vault.close()
        })
        expect(share.metadata.paths).not.toContain('private.md')
        expect(await files(share.store)).not.toContain('private.md')
    })

    it('keys the comment folder by the note’s path: comments on another plan.md stay out', async () => {
        // A note of the same name elsewhere, unshared, with a comment of its
        // own (the editor's `commentsFolderFor`: `comments/docs/plan/`).
        const device = deviceKey()
        const vault = await Vault.open(memoryVfs({ ...NOTES, 'docs/plan.md': '# Docs plan\n\nSecret plan words.\n', 'comments/docs/plan/theo 2026-10-02 10.00.md': '![[docs/plan#:~:text=Secret%20plan%20words]]\n\nNot for the share.\n' }), { versions: { signer: device.signer } })
        const share = await createShare(vault, { entry: 'notes/plan.md', store: memoryVfs(), device, follow: false })
        closers.push(() => {
            share.close()
            vault.close()
        })
        expect(share.metadata.paths).toContain('comments/notes/plan/')
        expect(share.metadata.paths.some((path) => 'comments/docs/plan/theo 2026-10-02 10.00.md'.startsWith(path) || path === 'comments/docs/plan/theo 2026-10-02 10.00.md')).toBe(false)
        expect(await files(share.store)).not.toContain('comments/docs/plan/theo 2026-10-02 10.00.md')
        // A root note keeps its folder as before.
        expect(shareCommentFolder({ metadata: { entry: 'plan.md' } } as Share)).toBe('comments/plan/')
    })

    it('follows links only when asked, and takes the vault only when asked', async () => {
        const linked = await sharer({ scope: 'linked' })
        expect(await files(linked.share.store)).toEqual([
            'comments/notes/plan/theo 2026-10-01 10.00.md',
            'diagram.png',
            'notes/Details.md',
            'notes/Other.md',
            'notes/plan.md',
            'other.png',
        ])
        const all = await sharer({ scope: 'all', includeComments: false })
        expect(await files(all.share.store)).toEqual(Object.keys(NOTES).sort())
        const bare = await sharer({ includeComments: false })
        expect(await files(bare.share.store)).toEqual(['diagram.png', 'notes/Details.md', 'notes/plan.md'])
    })

    it('records each file’s vault version, and takes history only when asked', async () => {
        const { vault, share } = await sharer()
        const head = (await vault.versions.head('notes/plan.md'))!
        expect(share.metadata.files['notes/plan.md']).toEqual({ version: head.id })
        expect((await share.log.head('notes/plan.md'))?.id).toBe(head.id)

        const device = deviceKey()
        const kept = await Vault.open(memoryVfs(NOTES), { versions: { signer: device.signer } })
        const first = (await kept.versions.head('notes/plan.md'))!
        await kept.versions.put('notes/plan.md', first.id, '# Plan, v2\n')
        const withHistory = await createShare(kept, { entry: 'notes/plan.md', store: memoryVfs(), device, follow: false, includeHistory: true })
        const without = await createShare(kept, { entry: 'notes/plan.md', store: memoryVfs(), device, follow: false })
        expect((await withHistory.log.history('notes/plan.md')).map((v) => v.id)).toEqual((await kept.versions.history('notes/plan.md')).map((v) => v.id))
        expect(await without.log.history('notes/plan.md')).toHaveLength(1)
        kept.close()
    })
})

describe('A share’s metadata and keys', () => {
    it('verifies, and a tampered copy does not', async () => {
        const { share, device } = await sharer()
        expect(verifyMetadata(share.metadata)).toBe(true)
        expect((await openShare(share.store, { device })).role).toBe('admin')
        const tampered = { ...share.metadata, title: 'Not the plan' }
        expect(verifyMetadata(tampered)).toBe(false)
        await share.store.writeFile('.vault/share.json', JSON.stringify(tampered))
        await expect(openShare(share.store, { device })).rejects.toThrow(/does not verify/)
    })

    it('derives each tier from the one above, never one from below', async () => {
        const { share } = await sharer()
        const contribute = share.secrets.contribute!
        const below = deriveSecrets('contribute', contribute)
        expect(Object.keys(below).sort()).toEqual(['comment', 'contribute', 'read'])
        expect(publicIdOf(below.comment!)).toBe(share.metadata.tiers.comment)
        expect(publicIdOf(below.read!)).toBe(share.metadata.tiers.read)
        expect(Object.keys(deriveSecrets('read', below.read!))).toEqual(['read'])
        expect(share.metadata.tiers.admin).toBe(share.id)
    })

    it('makes the link as §3.1 writes it, and reads it back', async () => {
        const { share } = await sharer()
        const peers = ['iroh:3f9a7c;relay=https://relay.example.net/', 'memory:sharer']
        const link = await shareLink(share, { rights: 'read', peers, open: 'notes/plan.md:~:text=ship%20it' })
        const at = (await share.log.head('notes/plan.md'))!.id
        expect(link).toBe(
            `https://notes.joinez.co/#v=1&share=${share.id}&r=${share.secretFor('read')}` +
                `&peer=iroh:3f9a7c;relay=https://relay.example.net/&peer=memory:sharer&open=notes/plan.md:~:text=ship%20it&at=${at}&name=Plan`,
        )
        expect(parseShareLink(link)).toEqual({
            v: 1,
            share: share.id,
            rights: 'read',
            secret: share.secretFor('read'),
            peers,
            open: 'notes/plan.md:~:text=ship%20it',
            at,
            name: 'Plan',
        })
        expect(await shareLink(share, { rights: 'edit', peers })).toContain(`&w=${share.secretFor('contribute')}`)
        expect(await shareLink(share, { rights: 'comment', peers })).toContain(`&c=${share.secretFor('comment')}`)
        expect(parseShareLink('https://notes.joinez.co/#v=1&share=abc&cap=ezcap1.xyz')).toBeNull()
        expect(parseShareLink('https://notes.joinez.co/#v=2&share=abc&r=x')).toBeNull()
        // Unknown keys are ignored, and names may hold anything.
        const named = await shareLink(share, { rights: 'read', peers: [], name: 'Q&A = 100%' })
        expect(parseShareLink(`${named}&future=1`)?.name).toBe('Q&A = 100%')
    })

    it('lets a holder make links for their tier and those below only', async () => {
        const { share } = await sharer()
        const { network, address: sharerAt } = serve(share)
        const reader = await joiner(await shareLink(share, { rights: 'comment', peers: [sharerAt] }), network, 'reader')
        expect(reader.share.role).toBe('comment')
        await expect(shareLink(reader.share, { rights: 'edit', peers: [] })).rejects.toThrow(/no contribute secret/)
        expect(await shareLink(reader.share, { rights: 'read', peers: [] })).toContain('&r=')
    })
})

describe('Rights in a share', () => {
    it('a read link cannot write: refused at home, and on every replica when a peer does not comply', async () => {
        const { share } = await sharer()
        const { network, address: sharerAt } = serve(share)
        const link = await shareLink(share, { rights: 'read', peers: [sharerAt] })
        const reader = await joiner(link, network, 'reader')
        const editor = await joiner(await shareLink(share, { rights: 'edit', peers: [sharerAt] }), network, 'editor')
        await waitFor(async () => (await reader.share.store.exists('notes/plan.md')) && (await editor.share.store.exists('notes/plan.md')))
        expect(reader.share.role).toBe('read')
        const head = (await reader.share.log.head('notes/plan.md'))!
        await expect(reader.share.log.put('notes/plan.md', head.id, 'mine now')).rejects.toBeInstanceOf(RefusedError)

        // The reader's own store, written by a log that ignores the rules.
        const rogue = new VersionLog(reader.share.store, { signer: reader.share.device.signer })
        await rogue.put('notes/plan.md', head.id, 'mine now')
        const { port1, port2 } = new MessageChannel()
        serveSync(rogue, port2)
        const refused: string[] = []
        const shareSide = serveSync(share.log, port1, { onRefused: (r) => refused.push(r.reason) })
        await shareSide.sync()
        shareSide.close()
        expect(refused).toEqual(['a read grant may not write notes/plan.md'])
        expect(await share.store.readFile('notes/plan.md')).toBe(NOTES['notes/plan.md'])
        // And so never forwarded: the editor, synced with the sharer, has it as it was.
        await editor.replication.syncAll()
        expect(await editor.share.store.readFile('notes/plan.md')).toBe(NOTES['notes/plan.md'])
    })

    it('a comment link writes comments and not notes', async () => {
        const { share } = await sharer()
        const { network, address: sharerAt } = serve(share)
        const commenter = await joiner(await shareLink(share, { rights: 'comment', peers: [sharerAt] }), network, 'commenter')
        await waitFor(async () => commenter.share.store.exists('notes/plan.md'))
        const reply = 'comments/notes/plan/ana 2026-10-27 09.00.md'
        expect((await commenter.share.log.put(reply, null, '![[plan#:~:text=Ship%20it]]\n\nThe next one.\n')).ok).toBe(true)
        await waitFor(async () => share.store.exists(reply))
        const head = (await commenter.share.log.head('notes/plan.md'))!
        await expect(commenter.share.log.put('notes/plan.md', head.id, 'rewritten')).rejects.toThrow(/a comment grant may not write notes\/plan.md/)
    })

    it('judges a move by where it goes: a comment link cannot move a comment into the notes', async () => {
        const { share } = await sharer()
        const { network, address: sharerAt } = serve(share)
        const commenter = await joiner(await shareLink(share, { rights: 'comment', peers: [sharerAt] }), network, 'commenter')
        await waitFor(async () => commenter.share.store.exists('notes/plan.md'))
        const comment = 'comments/notes/plan/theo 2026-10-01 10.00.md'
        await expect(commenter.share.log.move(comment, 'notes/taken.md')).rejects.toThrow(/a comment grant may not write notes\/taken.md/)
        // Signed by the commenter and sent anyway: refused where it lands.
        const head = (await share.log.head(comment))!
        const tombstone = { path: comment, content: '', size: 0, parents: [head.id], deleted: true as const, movedTo: 'notes/taken.md' }
        const id = versionId(tombstone)
        const signed = { ...tombstone, id, time: Date.now(), author: commenter.share.device.id, signature: toBase64(await commenter.share.device.signer.sign(new TextEncoder().encode(id))) }
        const result = await share.log.apply(comment, [signed])
        expect(result.refused.map((r) => r.reason)).toEqual(['a comment grant may not write notes/taken.md'])
        expect(await share.store.exists(comment)).toBe(true)
    })

    it('an edit link writes notes, and every holder gets them', async () => {
        const { share } = await sharer()
        const { network, address: sharerAt } = serve(share)
        const editor = await joiner(await shareLink(share, { rights: 'edit', peers: [sharerAt] }), network, 'editor')
        await waitFor(async () => editor.share.store.exists('notes/plan.md'))
        const head = (await editor.share.log.head('notes/plan.md'))!
        expect((await editor.share.log.put('notes/plan.md', head.id, '# Plan\n\nShip it Friday.\n')).ok).toBe(true)
        await waitFor(async () => (await share.store.readFile('notes/plan.md')) === '# Plan\n\nShip it Friday.\n')
        expect((await share.log.head('notes/plan.md'))?.author).toBe(editor.share.device.id)
    })

    it('honours the expiry: no writes after it, and no replication', async () => {
        let clock = 1_000_000
        const { share } = await sharer({ expiry: 1_000_500, now: () => clock })
        const head = (await share.log.head('notes/plan.md'))!
        expect((await share.log.put('notes/plan.md', head.id, 'before')).ok).toBe(true)
        clock = 1_001_000
        expect(share.expired).toBe(true)
        const next = (await share.log.head('notes/plan.md'))!
        await expect(share.log.put('notes/plan.md', next.id, 'after')).rejects.toThrow(/expired/)
        expect(() => replicateShare(share, memoryNetwork().transport(share.device.id))).toThrow(/expired/)
    })
})

describe('Holders reaching each other', () => {
    it('skip a stale peer and a gone one, and take the current state from another', async () => {
        const { share } = await sharer()
        const network = memoryNetwork()
        const sharerSide = serve(share, network)
        const sharerAt = sharerSide.address
        // A holder that synced once, then stopped hearing from the sharer.
        const stale = await joiner(await shareLink(share, { rights: 'edit', peers: [sharerAt] }), network, 'stale')
        await waitFor(async () => stale.share.store.exists('notes/plan.md'))
        stale.replication.close()
        stale.transport.close()
        const head = (await share.log.head('notes/plan.md'))!
        await share.log.put('notes/plan.md', head.id, '# Plan\n\nCurrent.\n')
        await sharerSide.replication.idle()
        // It serves again, at its old head, reaching nobody itself.
        const staleTransport = network.transport(stale.share.device.id)
        const staleAgain = replicateShare(stale.share, staleTransport)
        closers.push(() => (staleAgain.close(), staleTransport.close()))
        expect(await stale.share.store.readFile('notes/plan.md')).toBe(NOTES['notes/plan.md'])

        // A joiner whose link names a gone peer, the stale one, then the sharer.
        const link = await shareLink(share, { rights: 'read', peers: ['memory:gone', staleTransport.address, sharerAt] })
        const late = await joiner(link, network, 'late')
        await waitFor(async () => (await late.share.store.readFile('notes/plan.md')) === '# Plan\n\nCurrent.\n')
        await late.replication.idle()
        expect(late.errors.map((e) => (e as { code?: string }).code)).toEqual(['ECONNREFUSED'])
        expect(await files(late.share.store)).toEqual(await files(share.store))
    })
})

describe('A share and the vault it came from', () => {
    it('follows: an edit in the share reaches the sharer’s vault, and the vault’s edits reach the share', async () => {
        const { vault, share } = await sharer({ follow: true })
        const { network, address: sharerAt } = serve(share)
        const editor = await joiner(await shareLink(share, { rights: 'edit', peers: [sharerAt] }), network, 'editor')
        await waitFor(async () => editor.share.store.exists('notes/plan.md'))
        const head = (await editor.share.log.head('notes/plan.md'))!
        await editor.share.log.put('notes/plan.md', head.id, '# Plan\n\nFrom the editor.\n')
        await waitFor(async () => (await vault.fs.readFile('notes/plan.md')) === '# Plan\n\nFrom the editor.\n')
        // The sharer keeps editing in place.
        const mine = (await vault.versions.head('notes/plan.md'))!
        await vault.versions.put('notes/plan.md', mine.id, '# Plan\n\nFrom the sharer’s vault.\n')
        await waitFor(async () => (await editor.share.store.readFile('notes/plan.md')) === '# Plan\n\nFrom the sharer’s vault.\n')
        // Nothing outside the share went anywhere.
        expect(await files(editor.share.store)).not.toContain('private.md')
        // And nothing of the files' history from before the share.
        expect(await share.log.history('notes/plan.md')).toHaveLength(3)
    })

    it('lands a collaborator’s write that crosses the sharer’s own as a conflict copy', async () => {
        const { vault, share } = await sharer({ follow: true })
        const { network, address: sharerAt } = serve(share)
        const editor = await joiner(await shareLink(share, { rights: 'edit', peers: [sharerAt] }), network, 'editor')
        await waitFor(async () => editor.share.store.exists('notes/plan.md'))
        // The editor goes offline, and both write on the same version.
        editor.replication.close()
        const base = (await vault.versions.head('notes/plan.md'))!.id
        await editor.share.log.put('notes/plan.md', base, 'theirs')
        await vault.versions.put('notes/plan.md', base, 'mine')
        await share.following!.idle()
        editor.transport.close()
        const again = network.transport(editor.share.device.id)
        const back = replicateShare(editor.share, again, { peers: [sharerAt] })
        closers.push(() => (back.close(), again.close()))
        await waitFor(async () => (await files(vault.fs)).some((p) => p.startsWith('notes/plan (')))
        await share.following!.idle()
        const copies = (await files(vault.fs)).filter((p) => p.startsWith('notes/plan ('))
        expect(copies).toHaveLength(1)
        expect([await vault.fs.readFile('notes/plan.md'), await vault.fs.readFile(copies[0])].sort()).toEqual(['mine', 'theirs'])
    })

    it('keeps the comments on a note under the shared one’s name out: its comment folder is not a prefix of theirs', async () => {
        // `notes/plan.md` is shared; `notes/plan/secret.md` is not, and its
        // comments sit in `comments/notes/plan/secret/`, under the shared
        // note's folder `comments/notes/plan/`.
        const secret = 'comments/notes/plan/secret/theo 2026-10-02 10.00.md'
        const { vault, share } = await sharer({
            follow: true,
            now: Date.now,
        })
        expect(inFolderEntry('comments/notes/plan/', 'comments/notes/plan/ana 2026-10-27 09.00.md')).toBe(true)
        expect(inFolderEntry('comments/notes/plan/', secret)).toBe(false)
        const { network, address: sharerAt } = serve(share)
        const editor = await joiner(await shareLink(share, { rights: 'edit', peers: [sharerAt] }), network, 'editor')
        await waitFor(async () => editor.share.store.exists('notes/plan.md'))
        // The sharer comments on both, through the vault's log (which the share follows).
        const mine = 'comments/notes/plan/theo 2026-10-02 10.01.md'
        await vault.versions.put('notes/plan/secret.md', null, '# Secret\n\nNot for the share.\n')
        await vault.versions.put(secret, null, '![[notes/plan/secret#:~:text=Not%20for]]\n\nHush.\n')
        await vault.versions.put(mine, null, '![[plan#:~:text=Ship%20it]]\n\nShared.\n')
        await share.following!.idle()
        await waitFor(async () => editor.share.store.exists(mine))
        await share.following!.idle()
        expect(await share.store.exists(secret)).toBe(false)
        expect(await editor.share.store.exists(secret)).toBe(false)
        // Nor taken when the share is made.
        const again = await createShare(vault, { entry: 'notes/plan.md', store: memoryVfs(), device: deviceKey(), follow: false })
        closers.push(() => again.close())
        expect(await files(again.store)).not.toContain(secret)
        // And a peer's version there is refused, signed or not.
        await expect(editor.share.log.put('comments/notes/plan/secret/ana.md', null, 'x')).rejects.toThrow(/not in it/)
    })

    it('imports into the recipient’s vault, and a later import merges', async () => {
        const { share } = await sharer()
        const { network, address: sharerAt } = serve(share)
        const reader = await joiner(await shareLink(share, { rights: 'read', peers: [sharerAt] }), network, 'reader')
        await waitFor(async () => reader.share.store.exists('notes/plan.md'))
        const theirs = await Vault.open(memoryVfs({ 'mine.md': 'My own note.\n' }))
        closers.push(() => theirs.close())
        await importShare(theirs, reader.share)
        expect(await files(theirs.fs)).toEqual(['comments/notes/plan/theo 2026-10-01 10.00.md', 'diagram.png', 'mine.md', 'notes/Details.md', 'notes/plan.md'])
        // The share moves on; the recipient changed another file meanwhile.
        const head = (await share.log.head('notes/plan.md'))!
        await share.log.put('notes/plan.md', head.id, '# Plan, revised\n')
        const details = (await theirs.versions.head('notes/Details.md'))!
        await theirs.versions.put('notes/Details.md', details.id, 'My notes on the details.\n')
        await waitFor(async () => (await reader.share.store.readFile('notes/plan.md')) === '# Plan, revised\n')
        const report = await importShare(theirs, reader.share)
        expect(report.conflicts).toEqual([])
        expect(await theirs.fs.readFile('notes/plan.md')).toBe('# Plan, revised\n')
        expect(await theirs.fs.readFile('notes/Details.md')).toBe('My notes on the details.\n')
        // A merge, not a copy: the revision follows what was imported.
        expect((await theirs.versions.history('notes/plan.md')).map((v) => v.id)).toEqual((await share.log.history('notes/plan.md')).map((v) => v.id))
        // Nothing of the recipient's went back.
        expect(await share.store.exists('mine.md')).toBe(false)
        expect(await share.store.readFile('notes/Details.md')).toBe(NOTES['notes/Details.md'])
    })

    it('can be followed after the fact, and reopened as admin from the vault', async () => {
        const { vault, share, device } = await sharer()
        const follow = followShare(vault, share)
        closers.push(() => follow.close())
        const head = (await share.log.head('notes/plan.md'))!
        await share.log.put('notes/plan.md', head.id, 'from the share')
        await waitFor(async () => (await vault.fs.readFile('notes/plan.md')) === 'from the share')
        const { openOwnShare } = await import('./share.js')
        expect((await openOwnShare(vault, share.store, device)).secretFor('admin')).toBe(share.secretFor('admin'))
        expect(decodeKey(share.secretFor('admin')!)).toHaveLength(32)
    })
})

describe('Who a share answers', () => {
    it('serves nothing to a connection without a verified grant for the key at its other end', async () => {
        const { share } = await sharer()
        const { network, address } = serve(share)
        const stranger = deviceKey()
        const transport = network.transport(stranger.id)
        closers.push(() => transport.close())
        const connection = await transport.connect(address, shareChannel(share.id))
        const remote = peer(connection)
        await expect(remote.call('share.meta')).rejects.toThrow(/Not authorized/)
        await expect(remote.call('sync.summary', null, [''])).rejects.toThrow(/Not authorized/)
        await expect(remote.call('sync.ids', null, ['notes/plan.md'])).rejects.toThrow(/Not authorized/)
        // Someone else's grant, replayed, is not this key's.
        const reader = await joiner(await shareLink(share, { rights: 'read', peers: [address] }), network, 'reader')
        const theirs = reader.share.auth.all().filter((r) => r.kind === 'grant' && r.subject === reader.share.device.id)
        await remote.call('share.hello', theirs)
        await expect(remote.call('share.meta')).rejects.toThrow(/Not authorized/)
        // A grant of its own, from the read secret, opens it.
        const own = makeGrant(share.secrets.read!, { subject: stranger.id, role: 'read', prev: null, time: Date.now() })
        await remote.call('share.hello', [own])
        expect((await remote.call<{ id: string }>('share.meta')).id).toBe(share.id)
        remote.close()
    })

    it('replicates the share’s files only, never its .vault', async () => {
        const { share } = await sharer()
        const { network, address: sharerAt } = serve(share)
        const editor = await joiner(await shareLink(share, { rights: 'edit', peers: [sharerAt] }), network, 'editor')
        await waitFor(async () => editor.share.store.exists('notes/plan.md'))
        await expect(editor.share.log.put('.vault/share.json', null, '{}')).rejects.toThrow(/hidden/)
        // A file outside the share's paths stays where it was written.
        await editor.share.log.put('elsewhere.md', null, 'not shared')
        await editor.replication.syncAll()
        expect(await share.store.exists('elsewhere.md')).toBe(false)
        expect(verifyMetadata(JSON.parse(await share.store.readFile('.vault/share.json')))).toBe(true)
    })

    it('keeps the admin secret in a key store, and out of snapshots', async () => {
        const { vault, share, device } = await sharer()
        const kept = await vault.fs.readFile('.vault/shares/' + share.id + '.json')
        expect(kept).not.toContain(share.secretFor('admin')!)
        expect(await vault.fs.exists(`.vault/keys/share-${share.id}`)).toBe(true)
        const restored = memoryVfs()
        await restoreSnapshot(restored, await takeSnapshot(vault.fs))
        expect(await restored.exists('.vault/shares/' + share.id + '.json')).toBe(true)
        expect(await restored.exists(`.vault/keys/share-${share.id}`)).toBe(false)
        const { openOwnShare } = await import('./share.js')
        expect((await openOwnShare(vault, share.store, device)).role).toBe('admin')
    })

    it('waits for a grant’s prev before it verifies', async () => {
        const { share } = await sharer()
        const first = makeGrant(share.secrets.read!, { subject: deviceKey().id, role: 'read', prev: null, time: 1 })
        const second = makeGrant(share.secrets.read!, { subject: deviceKey().id, role: 'read', prev: first.id, time: 2 })
        const unknown = makeGrant(share.secrets.read!, { subject: deviceKey().id, role: 'read', prev: 'f'.repeat(64), time: 3 })
        expect(await share.auth.addAll([second, unknown, first])).toEqual([`${unknown.id.slice(0, 8)}: it follows a record not here`])
        expect(share.auth.has(second.id)).toBe(true)
    })
})


// ── Coverage, evaluated by the side that serves (m5-share-coverage.md) ──────

describe('A share’s coverage', () => {
    const PLAN = 'notes/plan.md'
    /** A sharer following its vault, served, and a joiner with `rights`. */
    async function shared(rights: 'read' | 'comment' | 'edit' = 'edit') {
        const { vault, share, device } = await sharer({ follow: true })
        const { network, address } = serve(share)
        const peer = await joiner(await shareLink(share, { rights, peers: [address] }), network, 'peer')
        await waitFor(async () => peer.share.store.exists(PLAN))
        return { vault, share, device, network, address, peer }
    }
    const textOf = async (vault: Vault, path: string) => new TextDecoder().decode(await vault.versions.read((await vault.versions.head(path))!))
    const edit = async (vault: Vault, path: string, change: (text: string) => string) => {
        const head = (await vault.versions.head(path))!
        await vault.versions.put(path, head.id, change(await textOf(vault, path)))
    }
    const settle = async (...shares: Share[]) => {
        for (let i = 0; i < 3; i++) for (const s of shares) await s.following?.idle()
    }
    const records = (share: Share) => share.auth.all().filter((r) => r.kind === 'coverage')
    /** A contributor's edit of the plan, arrived in the owner's vault. */
    const contributorWrites = async (peer: { share: Share }, vault: Vault, change: (text: string) => string) => {
        const head = (await peer.share.log.head(PLAN))!
        const theirs = change(new TextDecoder().decode(await peer.share.log.read(head)))
        await peer.share.log.put(PLAN, head.id, theirs)
        await waitFor(async () => (await vault.fs.readFile(PLAN)) === theirs)
        return theirs
    }

    it('takes a picture the owner names after sharing, and the record reaches the holder first', async () => {
        const { vault, share, peer } = await shared()
        await vault.versions.put('pictures/new.png', null, PNG)
        await edit(vault, PLAN, (t) => `${t}\n![](../pictures/new.png)\n`)
        await settle(share)
        // The owner's save names nothing by itself.
        expect(covered(share, 'pictures/new.png')).toBe(false)
        // The owner's editor says its person put it in.
        await share.following!.name(PLAN, '![](../pictures/new.png)')
        await waitFor(async () => peer.share.store.exists('pictures/new.png'))
        expect(covered(peer.share, 'pictures/new.png')).toBe(true)
        expect(records(peer.share).length).toBe(1)
        // Its history from before it was covered stays home.
        expect(await peer.share.log.history('pictures/new.png')).toHaveLength(1)
    })

    it('takes an embedded note, with what it embeds, and a picture whose file comes after its embed', async () => {
        const { vault, share, peer } = await shared()
        await share.following!.name(PLAN, '![[Other]]\n\n![[later.png]]')
        await waitFor(async () => peer.share.store.exists('notes/Other.md'))
        await waitFor(async () => peer.share.store.exists('other.png'))
        await vault.versions.put('later.png', null, PNG)
        await waitFor(async () => peer.share.store.exists('later.png'))
    })

    it('never takes a file a contributor names, nor on the owner’s later saves of the note', async () => {
        const { vault, share, peer } = await shared('edit')
        await contributorWrites(peer, vault, (t) => `${t}\n![[private]]\n\n\`\`\`md private.md\n\`\`\`\n`)
        await edit(vault, PLAN, (t) => t.replace('Ship it.', 'Ship it!'))
        await waitFor(async () => (await peer.share.store.readFile(PLAN)).includes('Ship it!'))
        await settle(share)
        expect(covered(share, 'private.md')).toBe(false)
        expect(await peer.share.store.exists('private.md')).toBe(false)
        expect(records(share)).toEqual([])
    })

    it('treats a suggestion accepted by a non-owner key as theirs', async () => {
        const { vault, share, peer } = await shared('edit')
        await contributorWrites(peer, vault, () => '# Plan\n\nAccepted: ![[private]]\n')
        await settle(share)
        expect(covered(share, 'private.md')).toBe(false)
    })

    // The owner's saves that carry a contributor's link: none is an act of
    // naming, whatever its diff (the m5 critique's cases).
    it('covers nothing when the owner renames a file a contributor embedded (the rename rewrites the link as the owner’s write)', async () => {
        const { vault, share, peer } = await shared('edit')
        await contributorWrites(peer, vault, (t) => `${t}\n![[private]]\n`)
        await vault.files.rename('private.md', 'private-old.md')
        expect(await vault.fs.readFile(PLAN)).toContain('private-old')
        await settle(share)
        expect(covered(share, 'private-old.md')).toBe(false)
        expect(await peer.share.store.exists('private-old.md')).toBe(false)
    })

    it('covers nothing when the owner restores a version a contributor wrote', async () => {
        const { vault, share, peer } = await shared('edit')
        const theirs = await contributorWrites(peer, vault, (t) => `${t}\n![[private]]\n`)
        await contributorWrites(peer, vault, (t) => t.replace('\n![[private]]\n', ''))
        await edit(vault, PLAN, () => theirs)
        await settle(share)
        expect(covered(share, 'private.md')).toBe(false)
    })

    it('covers nothing when the owner moves the note, or a contributor’s embed within it', async () => {
        const { vault, share, peer } = await shared('edit')
        await contributorWrites(peer, vault, (t) => `![[private]]\n\n${t}`)
        // The owner moves the embed to the end (a cut and a paste of the
        // contributor's text: the editor taints it, never names it).
        await edit(vault, PLAN, (t) => `${t.replace('![[private]]\n\n', '')}\n![[private]]\n`)
        await share.following!.taint(PLAN, '![[private]]')
        await settle(share)
        expect(covered(share, 'private.md')).toBe(false)
    })

    it('keeps a taint across a reload, and lifts it only when the owner names the link', async () => {
        const { vault, share, peer } = await shared('edit')
        await share.following!.taint(PLAN, '![[other.png]]')
        await settle(share)
        expect(await vault.fs.readFile(`.vault/shares/${share.id}.taint.json`)).toContain('other.png')
        // Followed again (a reload): the taint is still there.
        share.close()
        share.following = followShare(vault, share)
        await settle(share)
        expect(await vault.fs.readFile(`.vault/shares/${share.id}.taint.json`)).toContain('other.png')
        await share.following.name(PLAN, '![[other.png]]')
        await waitFor(async () => peer.share.store.exists('other.png'))
        expect(await vault.fs.readFile(`.vault/shares/${share.id}.taint.json`)).not.toContain('other.png')
    })

    it('never covers a hidden path or one out of the vault, whoever names it', async () => {
        const { vault, share } = await shared()
        await vault.fs.mkdir('.settings', { recursive: true })
        await vault.fs.writeFile('.settings/global.yaml', 'secret: 1\n')
        await share.following!.name(PLAN, '![[.settings/global.yaml]]\n\n![](../../escape.png)\n\n```doodle .x/d.svg\n```')
        await settle(share)
        for (const path of ['.settings/global.yaml', '../escape.png', 'escape.png', '.x/d.svg', 'notes/../private.md', '/private.md', '']) expect(covered(share, path)).toBe(false)
        // A record naming one does not verify, even the admin's.
        for (const files of [{ '.settings/global.yaml': 'x' }, { '../private.md': 'x' }, { 'notes/./private.md': 'x' }] as Record<string, string>[]) {
            expect(await share.auth.add(makeCoverage(share.device.seed, { share: share.id, files, prev: share.auth.head(), time: Date.now() }))).toMatch(/never covers/)
        }
    })

    it('keeps prefix siblings out: note.md is not note.md-secret, nor its comment folder another’s', async () => {
        const { share } = await shared()
        for (const path of ['notes/plan.md-secret/x.md', 'notes/plan.mdx', 'comments/notes/plan-secret/a.md', 'comments/notes/plan/secret/a.md', 'comments/notes/planned/a.md']) expect(covered(share, path)).toBe(false)
        expect(covered(share, 'comments/notes/plan/ana 2026-11-06 10.00.md')).toBe(true)
        expect(covered(share, 'comments/notes/plan/ana.reactions.jsonl')).toBe(true)
    })

    it('refuses a record by any key but an admin’s, and one of another share', async () => {
        const { vault, share, peer, device } = await shared('edit')
        const contributor = deriveSecrets('admin', decodeKey(share.secretFor('admin')!)).contribute!
        const forged = [
            makeCoverage(contributor, { share: share.id, files: { 'private.md': 'x' }, prev: null, time: Date.now() }),
            makeCoverage(peer.share.device.seed, { share: share.id, files: { 'private.md': 'x' }, prev: null, time: Date.now() }),
        ]
        for (const record of forged) expect(await share.auth.add(record)).toMatch(/cannot extend|neither a tier key nor an admin/)
        expect(await peer.share.auth.add(forged[1])).toMatch(/cannot extend|neither a tier key nor an admin/)
        // The same owner device's record of another share it administers.
        const other = await createShare(vault, { entry: 'journal.md', store: memoryVfs(), device })
        closers.push(() => other.close())
        await other.following!.name('journal.md', '![[private]]')
        await waitFor(async () => covered(other, 'private.md'))
        for (const record of records(other)) expect(await share.auth.add(record)).toMatch(/another share/)
        expect(covered(share, 'private.md')).toBe(false)
    })

    it('leaves coverage records out of the grant chain: a replica from before coverage takes grants made after one', async () => {
        const { share, network, address } = await shared('edit')
        await share.following!.name(PLAN, '![[other.png]]')
        await waitFor(async () => records(share).length === 1)
        const reader = await joiner(await shareLink(share, { rights: 'read', peers: [address] }), network, 'reader')
        const late = reader.share.auth.all().find((r) => r.kind === 'grant' && r.subject === reader.share.device.id)!
        expect(records(share).some((r) => r.id === late.prev)).toBe(false)
        // A log that refuses coverage records (an old replica) verifies it.
        const old = new AuthLog(memoryVfs(), share.metadata)
        const grants = share.auth.all().filter((r) => r.kind === 'grant')
        expect(await old.addAll(grants)).toEqual([])
    })

    it('refuses a commenter’s comment in another note’s folder, at home and everywhere', async () => {
        const { vault, share, peer } = await shared('comment')
        await expect(peer.share.log.put('comments/private/ana 2026-11-06 10.00.md', null, '![[private]]\n\nHi.\n')).rejects.toThrow(/not covered/)
        const mine = 'comments/notes/plan/ana 2026-11-06 10.01.md'
        await peer.share.log.put(mine, null, '![[plan#:~:text=Ship%20it]]\n\nSee ![[private]].\n')
        await waitFor(async () => vault.fs.exists(mine))
        await settle(share)
        expect(covered(share, 'private.md')).toBe(false)
    })

    it('a holder serves another holder only what the owner covered, and the records with it, while the owner is offline', async () => {
        const { vault, share, network, peer } = await shared('edit')
        await vault.versions.put('late.png', null, PNG)
        await share.following!.name(PLAN, '![[late.png]]')
        await waitFor(async () => peer.share.store.exists('late.png'))
        await peer.share.log.put('draft.md', null, 'Mine.\n')
        share.close()
        const link = await shareLink(peer.share, { rights: 'read', peers: [peer.transport.address] })
        const second = await joiner(link, network, 'second')
        await waitFor(async () => second.share.store.exists('late.png'))
        expect(covered(second.share, 'late.png')).toBe(true)
        await second.replication.idle()
        await peer.replication.idle()
        expect(await second.share.store.exists('draft.md')).toBe(false)
        expect(await second.share.store.exists('private.md')).toBe(false)
    })

    it('keeps a reaction on a comment in its folder, by its key, so it crosses both ways; one in another’s name is refused', async () => {
        const device = deviceKey()
        const vault = await Vault.open(memoryVfs(NOTES), { identity: 'theo', versions: { signer: device.signer } })
        const share = await createShare(vault, { entry: PLAN, store: memoryVfs(), device })
        closers.push(() => (share.close(), vault.close()))
        const { network, address } = serve(share)
        const peer = await joiner(await shareLink(share, { rights: 'comment', peers: [address] }), network, 'peer')
        const comment = 'comments/notes/plan/theo 2026-10-01 10.00.md'
        await waitFor(async () => peer.share.store.exists(comment))
        const to = { doc: comment, ref: 'plan#:~:text=Ship%20it' }
        const theoFile = `comments/notes/plan/theo.${device.id}.reactions.jsonl`
        await vault.reactions.toggle(to, '✅')
        await waitFor(async () => peer.share.store.exists(theoFile))
        const theirs = new Vault(peer.share.store, {
            identity: 'ana',
            watch: false,
            dir: '.vault/joined',
            reactionKey: peer.share.device.id,
            reactionWriter: async (path, text) => void (await peer.share.log.put(path, (await peer.share.log.head(path))?.id ?? null, text)),
        })
        closers.push(() => theirs.close())
        await theirs.reactions.toggle(to, '🎉')
        await waitFor(async () => vault.fs.exists(`comments/notes/plan/ana.${peer.share.device.id}.reactions.jsonl`))
        expect((await vault.reactions.on(comment)).map((r) => `${r.by} ${r.emoji}`).sort()).toEqual(['ana 🎉', 'theo ✅'])
        expect((await theirs.reactions.on(comment)).map((r) => `${r.by} ${r.emoji}`).sort()).toEqual(['ana 🎉', 'theo ✅'])
        // The commenter writing the owner's file (a ✅ in theo's name), or
        // one unkeyed in theo's name: refused at home.
        const line = JSON.stringify({ at: '2026-11-06T10:00Z', doc: comment, ref: to.ref, emoji: '✅' }) + '\n'
        await expect(peer.share.log.put(theoFile, (await peer.share.log.head(theoFile))?.id ?? null, line)).rejects.toThrow(/another key/)
        await expect(peer.share.log.put('comments/notes/plan/theo.reactions.jsonl', null, line)).rejects.toThrow(/another key/)
        // Taken back, on both sides.
        await vault.reactions.toggle(to, '✅')
        await waitFor(async () => !(await theirs.reactions.on(comment)).some((r) => r.emoji === '✅'))
        const reader = await joiner(await shareLink(share, { rights: 'read', peers: [address] }), network, 'reader')
        await expect(reader.share.log.put(`comments/notes/plan/rex.${reader.share.device.id}.reactions.jsonl`, null, '{}\n')).rejects.toThrow()
        await vault.reactions.toggle({ doc: 'private.md', ref: null }, '👍')
        expect(await vault.fs.exists('.vault/state/theo/reactions.jsonl')).toBe(true)
        await share.following!.idle()
        expect(await peer.share.store.exists('.vault/state/theo/reactions.jsonl')).toBe(false)
    })

    it('reads a share made before records as its paths alone, and keeps working', async () => {
        const { share, peer } = await shared('edit')
        expect(share.auth.covered().size).toBe(0)
        for (const path of share.metadata.paths.filter((p) => !p.endsWith('/'))) expect(covered(peer.share, path)).toBe(true)
    })
})
