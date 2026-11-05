// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The vault over the browser's stores: the OPFS and IndexedDB, each forced,
 * through storage's workers (`browserVfs`), in Chromium (`vitest.config.ts`)
 * and Firefox (`vitest.firefox.config.ts`). The Node suites hold the
 * vault's logic over memory and disk; this file holds what a store changes:
 * the index built by walking it, writes and watches through it, the
 * version log's batches, comments written where they live, a vault
 * restored from a snapshot and searched, and a vault switched from one
 * store to the other by its archive, keeping its history.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { applyBatch, clearVault, exportVault, importVault, memoryVfs, takeSnapshot, type FileVersion, type VfsInterface, type VfsWrite } from '@joinezco/storage'
import { browserVfs, removeIdbVault, removeOpfsBucket, type Backend } from '@joinezco/storage/browser'
import { Vault } from './vault.js'

let n = 0
const run = Date.now().toString(36)
const names: string[] = []
const fresh = (label: string) => {
    const name = `vault-${run}-${label}-${n++}`
    names.push(name)
    return name
}

afterAll(async () => {
    await Promise.all(names.flatMap((name) => [removeOpfsBucket(name).catch(() => {}), removeIdbVault(name).catch(() => {})]))
})

/** A store of the browser's, forced to `backend`, holding `files`. */
async function seeded(backend: Backend, files: Record<string, string>, name = fresh(backend)): Promise<VfsInterface & { backend: Backend }> {
    const fs = await browserVfs(name, { backend: backend as 'opfs' | 'indexeddb' })
    const writes: VfsWrite[] = []
    for (const [path, data] of Object.entries(files)) {
        const parent = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
        if (parent) writes.push({ op: 'mkdir', path: parent })
        writes.push({ op: 'write', path, data })
    }
    await applyBatch(fs, writes)
    return fs
}

/** `fs` with its batches counted. */
function counting(fs: VfsInterface): VfsInterface & { batches: VfsWrite[][] } {
    const batches: VfsWrite[][] = []
    return {
        readFile: (p) => fs.readFile(p),
        writeFile: (p, d) => fs.writeFile(p, d),
        readBytes: (p) => fs.readBytes(p),
        writeBytes: (p, d) => fs.writeBytes(p, d),
        rename: (a, b) => fs.rename(a, b),
        watch: (p, o) => fs.watch(p, o),
        mkdir: (p, o) => fs.mkdir(p, o),
        readDir: (p) => fs.readDir(p),
        exists: (p) => fs.exists(p),
        stat: (p) => fs.stat(p),
        unlink: (p) => fs.unlink(p),
        batch: async (writes) => {
            batches.push(writes)
            await applyBatch(fs, writes)
        },
        batches,
    }
}

const NOTES = {
    'projects/Plan.md': '# Plan\n\nWe ship it. ^abc\n',
    'reviews/2026-09-13.md': '# Review\n\n![[Plan#:~:text=ship%20it]]\nWhich release?\n',
    'index.md': 'See [[Plan]] and [[missing]].\n',
}

for (const backend of ['opfs', 'indexeddb'] as const) {
    describe(`A vault over the browser's ${backend}`, () => {
        it('indexes what it walks, and follows writes through it', async () => {
            const vault = await Vault.open(await seeded(backend, NOTES), { watch: false })
            expect(vault.paths()).toEqual(['index.md', 'projects/Plan.md', 'reviews/2026-09-13.md'])
            expect((await vault.links.backlinks('projects/Plan.md')).map((l) => l.source)).toEqual(['index.md', 'reviews/2026-09-13.md'])
            expect((await vault.links.unresolved()).map((l) => l.target)).toEqual(['missing.md'])
            await vault.fs.writeFile('missing.md', '# Here now')
            expect(await vault.links.unresolved()).toEqual([])
            expect((await vault.search.search('ship')).map((h) => h.path)).toContain('projects/Plan.md')
        })

        it('hears another connection write, through the store’s watch', async () => {
            const name = fresh(`watch-${backend}`)
            const vault = await Vault.open(await seeded(backend, { 'a.md': 'to [[b]]' }, name))
            const other = await browserVfs(name, { backend })
            const changed = new Promise<void>((resolve) => vault.subscribe(resolve))
            await other.writeFile('b.md', '# B')
            await changed
            expect((await vault.links.backlinks('b.md')).map((l) => l.source)).toEqual(['a.md'])
            vault.close()
        })

        it('appends a version in one batch, and keeps conflicts and history', async () => {
            const store = counting(await seeded(backend, { 'a.md': '# A' }))
            const vault = await Vault.open(store, { watch: false })
            const head = (await vault.versions.head('a.md')) as FileVersion
            store.batches.length = 0
            const next = await vault.versions.put('a.md', head.id, '# A, again')
            expect(next.ok).toBe(true)
            // The file, its object, the version and the head: one commit.
            expect(store.batches.length).toBe(1)
            expect(store.batches[0].filter((w) => w.op === 'write').map((w) => w.path)).toEqual([
                'a.md',
                expect.stringMatching(/^\.vault\/objects\//),
                expect.stringMatching(/^\.vault\/versions\/a\.md\/[0-9a-f]{64}\.json$/),
                '.vault/versions/a.md/HEAD',
            ])
            expect(await store.readFile('a.md')).toBe('# A, again')
            // A stale write: a conflict copy, the file left alone.
            const stale = await vault.versions.put('a.md', head.id, '# A, elsewhere')
            expect(stale.ok).toBe(false)
            expect(await store.readFile('a.md')).toBe('# A, again')
            if (!stale.ok) expect(await store.readFile(stale.conflict.path)).toBe('# A, elsewhere')
            expect((await vault.versions.history('a.md')).length).toBe(2)
            // The index has the text written through the log.
            expect((await vault.search.search('again')).map((h) => h.path)).toEqual(['a.md'])
        })

        it('writes a new document and its folder in one batch, and its comments where they live', async () => {
            const store = counting(await seeded(backend, NOTES))
            const vault = await Vault.open(store, { watch: false })
            store.batches.length = 0
            await vault.files.create('comments/Plan/theo 2026-10-30 12.00.md', '![[Plan#^abc]]\nShip when?\n')
            expect(store.batches.length).toBe(1)
            expect(store.batches[0].map((w) => w.op)).toEqual(['mkdir', 'write'])
            const about = await vault.comments.about('projects/Plan.md')
            expect(about.map((r) => [r.source, r.body])).toEqual([
                ['comments/Plan/theo 2026-10-30 12.00.md', 'Ship when?'],
                ['reviews/2026-09-13.md', 'Which release?'],
            ])
            const written = await vault.comments.update(about[1], { link: about[1].link, body: 'Which release? The next.' })
            expect(written?.body).toBe('Which release? The next.')
            expect(await store.readFile('reviews/2026-09-13.md')).toContain('Which release? The next.')
            // Its last reference gone and nothing else left: the document goes.
            const [mine] = await vault.comments.in('comments/Plan/theo 2026-10-30 12.00.md')
            expect(await vault.comments.update(mine, null)).toBeNull()
            expect(await store.exists('comments/Plan/theo 2026-10-30 12.00.md')).toBe(false)
        })

        it('renames keeping links, the history following', async () => {
            const vault = await Vault.open(await seeded(backend, NOTES), { watch: false })
            const head = (await vault.versions.head('projects/Plan.md'))!
            expect(await vault.rename('projects/Plan.md', 'archive/Plan 2026.md')).toBeGreaterThan(0)
            expect(await vault.fs.readFile('index.md')).toBe('See [[Plan 2026]] and [[missing]].\n')
            const next = await vault.versions.put('archive/Plan 2026.md', head.id, '# Plan, moved')
            expect(next.ok).toBe(true)
            expect((await vault.versions.history('archive/Plan 2026.md')).map((v) => v.path)).toEqual(['archive/Plan 2026.md', 'projects/Plan.md'])
        })

        it('opens restored from a snapshot, and searches it', async () => {
            const files: Record<string, string> = {}
            for (let i = 0; i < 120; i++) files[`notes/n${i}.md`] = `# Note ${i}\n\nThe word ${i % 7 === 0 ? 'sevenfold' : 'plain'} is here.\n`
            const snapshot = await takeSnapshot(memoryVfs(files))
            const fs = await browserVfs(fresh(`snap-${backend}`), { backend, snapshot })
            expect(fs.backend).toBe(backend)
            const vault = await Vault.open(fs, { watch: false })
            expect(vault.paths().length).toBe(120)
            expect((await vault.search.search('sevenfold')).length).toBe(18)
        })
    })
}

describe('A vault switched to the other store (export, clear, switch, import)', () => {
    it('keeps its files, history, comments and links, both ways', async () => {
        let zip: Uint8Array | null = null
        const name = fresh('switched')
        let first = await seeded('opfs', NOTES, name)
        const before = await Vault.open(first, { watch: false })
        const head = (await before.versions.head('index.md'))!
        await before.versions.put('index.md', head.id, 'See [[Plan]], [[missing]] and more.\n')
        for (const backend of ['indexeddb', 'opfs'] as const) {
            zip = await exportVault(first)
            await clearVault(first)
            // The same vault's name in the other store: empty until the import.
            const next = await browserVfs(name, { backend })
            expect(await next.readDir('')).toEqual([])
            expect(next.backend).toBe(backend)
            await importVault(next, zip)
            const vault = await Vault.open(next, { watch: false })
            expect(vault.paths()).toEqual(['index.md', 'projects/Plan.md', 'reviews/2026-09-13.md'])
            expect((await vault.versions.history('index.md')).length).toBe(2)
            expect(await vault.fs.readFile('index.md')).toBe('See [[Plan]], [[missing]] and more.\n')
            expect((await vault.links.backlinks('projects/Plan.md')).map((l) => l.source)).toEqual(['index.md', 'reviews/2026-09-13.md'])
            expect((await vault.comments.about('projects/Plan.md')).map((r) => r.body)).toEqual(['Which release?'])
            expect([...(await exportVault(next))]).toEqual([...zip])
            first = next
        }
    })
})
