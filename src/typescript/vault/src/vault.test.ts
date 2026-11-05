// SPDX-License-Identifier: AGPL-3.0-only
import { afterAll, describe, expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname as nodeDirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { dirname, fileOperations, memoryVfs, normalizePath, walk, type FileVersion, type VfsInterface } from '@joinezco/storage'
import { nodeVfs } from '@joinezco/storage/node'
import { Vault } from './vault.js'
import { isNote } from './note.js'
import { caseInsensitive } from './testing/case-insensitive.js'

const FIXTURE = join(nodeDirname(fileURLToPath(import.meta.url)), '__fixtures__', 'vault')

/** Every file of the fixture vault, dot-directories included, as bytes. */
async function fixtureFiles(): Promise<Record<string, Uint8Array>> {
    const disk = nodeVfs(FIXTURE)
    const out: Record<string, Uint8Array> = {}
    for await (const rooted of walk(disk, '/')) out[normalizePath(rooted)] = await disk.readBytes(rooted)
    return out
}

/** A writable copy of the fixture vault, in memory. */
async function fixtureCopy(): Promise<VfsInterface> {
    return memoryVfs(await fixtureFiles())
}

/** What the index says about every note: backlinks per note, and the dangling links. */
async function snapshot(vault: Vault) {
    const notes = vault.paths().filter(isNote)
    return {
        files: vault.paths(),
        backlinks: Object.fromEntries(await Promise.all(notes.map(async (n) => [n, await vault.links.backlinks(n)]))),
        unresolved: await vault.links.unresolved(),
    }
}

const tick = () => new Promise((r) => setTimeout(r, 0))

const temps: string[] = []
afterAll(async () => {
    await Promise.all(temps.map((d) => rm(d, { recursive: true, force: true })))
})

/** The stores that run in Node, each seeded with `files`. */
const stores: [string, (files: Record<string, string>) => Promise<VfsInterface>][] = [
    ['memory', async (files) => memoryVfs(files)],
    [
        'node',
        async (files) => {
            const dir = await mkdtemp(join(tmpdir(), 'storage-vault-'))
            temps.push(dir)
            const fs = nodeVfs(dir)
            for (const [path, content] of Object.entries(files)) {
                const parent = dirname(path)
                if (parent) await fs.mkdir(parent, { recursive: true })
                await fs.writeFile(path, content)
            }
            return fs
        },
    ],
]

describe('the link index, rebuilt from a fixture vault', () => {
    it('knows every file, what links where, and what points nowhere', async () => {
        const vault = await Vault.open(nodeVfs(FIXTURE), { watch: false })
        expect(vault.paths()).toEqual([
            'archive/2025/plan.md',
            'attachments/diagram.png',
            'index.md',
            'projects/plan.md',
            'projects/roadmap.md',
        ])
        expect((await vault.links.backlinks('index.md'))).toEqual([
            { source: 'archive/2025/plan.md', target: 'index.md', line: 3 },
            { source: 'projects/plan.md', target: 'index.md', line: 5 },
            { source: 'projects/plan.md', target: 'index.md', line: 5 },
        ])
        expect((await vault.links.backlinks('projects/plan.md'))).toEqual([
            { source: 'index.md', target: 'projects/plan.md', line: 3 },
            { source: 'index.md', target: 'projects/plan.md', line: 7 },
            { source: 'index.md', target: 'projects/plan.md', line: 7 },
            { source: 'projects/roadmap.md', target: 'projects/plan.md', line: 3 },
        ])
        expect((await vault.links.backlinks('archive/2025/plan.md')).map((l) => l.source)).toEqual(['projects/roadmap.md'])
        expect((await vault.links.backlinks('projects/roadmap.md')).map((l) => l.source)).toEqual(['index.md', 'projects/plan.md'])
        expect((await vault.links.backlinks('attachments/diagram.png')).map((l) => l.line)).toEqual([9, 9])
        expect((await vault.links.unresolved())).toEqual([
            { source: 'index.md', target: 'missing note.md', line: 7 },
            { source: 'projects/plan.md', target: 'projects/ghost.md', line: 7 },
        ])
        vault.close()
    })

    it('reaches the same index incrementally, one write at a time, targets last', async () => {
        const rebuilt = await Vault.open(nodeVfs(FIXTURE), { watch: false })
        const vault = await Vault.open(memoryVfs(), { watch: false })
        const files = Object.entries(await fixtureFiles()).reverse()
        for (const [path, bytes] of files) {
            const parent = path.split('/').slice(0, -1).join('/')
            if (parent) await vault.fs.mkdir(parent, { recursive: true })
            await vault.fs.writeBytes(path, bytes)
        }
        expect(await snapshot(vault)).toEqual(await snapshot(rebuilt))
        // And the index a fresh walk of that vault builds agrees with both.
        await vault.rebuild()
        expect(await snapshot(vault)).toEqual(await snapshot(rebuilt))
    })

    it('resolves and suggests the way the index counts', async () => {
        const vault = await Vault.open(nodeVfs(FIXTURE), { watch: false })
        expect(await vault.links.resolve('plan', 'index.md')).toEqual({ path: 'projects/plan.md', exists: true })
        expect(await vault.links.resolve('ghost', 'projects/plan.md')).toEqual({ path: 'projects/ghost.md', exists: false })
        expect(await vault.links.resolve('roadmap', 'projects/plan.md', 'markdown')).toEqual({
            path: 'projects/roadmap.md',
            exists: true,
        })
        const suggestions = await vault.links.suggest!('pla', 'index.md')
        expect(suggestions.map((s) => [s.path, s.link])).toEqual([
            ['projects/plan.md', 'plan'],
            ['archive/2025/plan.md', '2025/plan'],
        ])
    })
})

describe('renaming keeps every link meaning what it meant', () => {
    it('rewrites links to a moved note, in the style they were written', async () => {
        const store = await fixtureCopy()
        const vault = await Vault.open(store, { watch: false })
        expect(await vault.links.rename('projects/plan.md', 'projects/planning.md')).toBe(4)
        const index = await store.readFile('index.md')
        expect(index).toContain('related: "[[projects/planning]]"')
        expect(index).toContain('See [[planning]] and [[planning#Goals|the goals]]')
        expect(await store.readFile('projects/roadmap.md')).toContain('First [[planning]], then [[archive/2025/plan]]')
        // The moved note's own links still lead where they did.
        const moved = await store.readFile('projects/planning.md')
        expect(moved).toContain('Back to [[index]]. See [the roadmap](roadmap.md) and [[../index#Index|home]].')
        expect(await vault.links.backlinks('projects/planning.md')).toHaveLength(4)
        expect(await vault.links.backlinks('projects/plan.md')).toEqual([])
    })

    it('moves a directory, rewriting paths into it and nothing that still resolves', async () => {
        const store = await fixtureCopy()
        const vault = await Vault.open(store, { watch: false })
        const before = await store.readFile('projects/plan.md')
        await vault.rename('projects', 'work')
        const index = await store.readFile('index.md')
        expect(index).toContain('related: "[[work/plan]]"')
        expect(index).toContain('See [[plan]] and [[Plan#Goals|the goals]], the [roadmap](work/roadmap.md)')
        expect(await store.readFile('work/plan.md')).toBe(before)
        expect(vault.paths()).toContain('work/roadmap.md')
        expect((await vault.links.backlinks('work/roadmap.md')).map((l) => l.source)).toEqual(['index.md', 'work/plan.md'])
    })

    it('lengthens a wikilink the new name would otherwise capture', async () => {
        const store = await fixtureCopy()
        await store.mkdir('notes', { recursive: true })
        await store.writeFile('notes/x.md', 'Current: [[plan]]\n')
        const vault = await Vault.open(store, { watch: false })
        expect((await vault.links.resolve('plan', 'notes/x.md'))?.path).toBe('projects/plan.md')
        // The archived plan moves beside x.md, where `[[plan]]` would now find it.
        await vault.rename('archive/2025/plan.md', 'notes/plan.md')
        expect(await store.readFile('notes/x.md')).toBe('Current: [[projects/plan]]\n')
        expect(await store.readFile('projects/roadmap.md')).toContain('then [[notes/plan]]')
        expect((await vault.links.resolve('projects/plan', 'notes/x.md'))?.path).toBe('projects/plan.md')
    })

    it('moves an attachment, rewriting image paths and leaving name links that still resolve', async () => {
        const store = await fixtureCopy()
        const vault = await Vault.open(store, { watch: false })
        const bytes = await store.readBytes('attachments/diagram.png')
        await vault.rename('attachments/diagram.png', 'media/diagram.png')
        expect([...(await store.readBytes('media/diagram.png'))]).toEqual([...bytes])
        expect(await store.readFile('index.md')).toContain('![diagram](media/diagram.png) and an embed ![[diagram.png]]')
    })

    it('moves a note whose link wraps an image, fixing both paths', async () => {
        const store = memoryVfs({
            'a/n.md': 'See [![thumb](thumb.png)](full.png) end\n',
            'a/thumb.png': new Uint8Array([1]),
            'a/full.png': new Uint8Array([2]),
        })
        await store.mkdir('b', { recursive: true })
        const vault = await Vault.open(store, { watch: false })
        await vault.rename('a/n.md', 'b/n.md')
        expect(await store.readFile('b/n.md')).toBe('See [![thumb](../a/thumb.png)](../a/full.png) end\n')
    })

    it('counts and rewrites links written with escapes: aliases in tables, parentheses in paths', async () => {
        const store = memoryVfs({
            'Meeting (2026).md': '# Meeting',
            'plan.md': '# Plan',
            'index.md': '| note | link |\n|---|---|\n| p | [[plan\\|The plan]] |\n\nSee [m](Meeting%20\\(2026\\).md).\n',
        })
        const vault = await Vault.open(store, { watch: false })
        expect((await vault.links.backlinks('plan.md')).map((l) => l.source)).toEqual(['index.md'])
        expect((await vault.links.backlinks('Meeting (2026).md')).map((l) => l.source)).toEqual(['index.md'])
        expect((await vault.links.unresolved())).toEqual([])
        await vault.rename('plan.md', 'next.md')
        await vault.rename('Meeting (2026).md', 'Meeting 2026.md')
        const index = await store.readFile('index.md')
        expect(index).toContain('| p | [[next\\|The plan]] |')
        expect(index).toContain('See [m](Meeting%202026.md).')
    })

    it('renames a note to another spelling of its name on a disk that ignores case', async () => {
        const store = caseInsensitive(memoryVfs({ 'plan.md': '# Plan', 'index.md': 'See [[plan]] and [p](plan.md).' }))
        const vault = await Vault.open(store, { watch: false })
        await vault.rename('plan.md', 'Plan.md')
        expect((await store.readDir('/')).map(([name]) => name).sort()).toEqual(['Plan.md', 'index.md'])
        expect(await store.readFile('Plan.md')).toBe('# Plan')
        expect(await store.readFile('index.md')).toBe('See [[plan]] and [p](Plan.md).')
        // Another file's name, however spelled, is still taken.
        await store.writeFile('a.md', 'a')
        await expect(vault.rename('a.md', 'PLAN.md')).rejects.toThrow(/exists/)
        await expect(fileOperations(store).rename('a.md', 'pLaN.md')).rejects.toThrow(/exists/)
        expect(await fileOperations(store).rename('a.md', 'A.md')).toBe(0)
        expect((await store.readDir('/')).map(([name]) => name).sort()).toEqual(['A.md', 'Plan.md', 'index.md'])
    })

    it('refuses to replace an existing file', async () => {
        const vault = await Vault.open(await fixtureCopy(), { watch: false })
        await expect(vault.rename('projects/plan.md', 'index.md')).rejects.toThrow(/exists/)
    })
})

describe('keeping current', () => {
    it('follows writes through vault.fs, and tells subscribers once per burst', async () => {
        const vault = await Vault.open(memoryVfs({ 'a.md': 'to [[b]]' }), { watch: false })
        let notified = 0
        vault.subscribe(() => notified++)
        expect((await vault.links.unresolved()).map((l) => l.target)).toEqual(['b.md'])
        await vault.fs.writeFile('b.md', '# B')
        await vault.fs.writeFile('c.md', 'also [[b]]')
        await tick()
        expect(notified).toBe(1)
        expect((await vault.links.unresolved())).toEqual([])
        expect((await vault.links.backlinks('b.md')).map((l) => l.source)).toEqual(['a.md', 'c.md'])
        await vault.fs.unlink('b.md')
        expect((await vault.links.unresolved()).map((l) => l.source)).toEqual(['a.md', 'c.md'])
    })

    it('follows changes made outside it, through the store’s watch', async () => {
        const store = memoryVfs({ 'a.md': 'to [[b]]' })
        const vault = await Vault.open(store)
        const changed = new Promise<void>((resolve) => vault.subscribe(resolve))
        await store.writeFile('b.md', '# B')
        await changed
        expect((await vault.links.backlinks('b.md')).map((l) => l.source)).toEqual(['a.md'])
        vault.close()
    })

    it('renames while watching the store as it would without: the move’s own events change nothing', async () => {
        const store = memoryVfs({ 'a/plan.md': '# Plan', 'x.md': 'See [[plan]].' })
        const vault = await Vault.open(store)
        expect(await vault.rename('a/plan.md', 'b/plan.md')).toBe(0)
        expect(await store.readFile('x.md')).toBe('See [[plan]].')
        await tick()
        expect((await vault.links.backlinks('b/plan.md')).map((l) => l.source)).toEqual(['x.md'])
        vault.close()
    })

    it('walks around what it leaves out, and past what it cannot read', async () => {
        const store = memoryVfs({ 'a.md': '[[b]]', 'b.md': '# B', '.git/objects/x': 'blob', 'locked/c.md': '# C' })
        const listed: string[] = []
        const spy: VfsInterface = {
            ...store,
            readFile: async (path) => {
                if (normalizePath(path) === 'b.md') throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
                return store.readFile(path)
            },
            readDir: async (path) => {
                listed.push(normalizePath(path))
                if (normalizePath(path) === 'locked') throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
                return store.readDir(path)
            },
        }
        const vault = await Vault.open(spy, { watch: false })
        expect(vault.paths()).toEqual(['a.md', 'b.md'])
        expect(listed.some((p) => p.startsWith('.git'))).toBe(false)
        // b.md could not be read, but [[b]] still finds it.
        expect((await vault.links.unresolved())).toEqual([])
    })

    it('hears changes made while it is first read', async () => {
        const store = memoryVfs({ 'a.md': '# A' })
        let wrote = false
        const spy: VfsInterface = {
            ...store,
            // Another program writes just after the walk has listed the root.
            readDir: async (path) => {
                const listed = await store.readDir(path)
                if (!wrote) {
                    wrote = true
                    await store.writeFile('late.md', '# Late')
                }
                return listed
            },
        }
        const vault = new Vault(spy)
        await vault.ready
        await waitUntil(() => vault.paths().includes('late.md'))
        vault.close()
    })

    it('leaves dot-directories out', async () => {
        const vault = await Vault.open(await fixtureCopy(), { watch: false })
        expect(vault.paths().some((f) => f.startsWith('.obsidian'))).toBe(false)
        await vault.fs.mkdir('.vault', { recursive: true })
        await vault.fs.writeFile('.vault/state.md', '[[index]]')
        expect((await vault.links.backlinks('index.md')).some((l) => l.source.startsWith('.'))).toBe(false)
    })
})

async function waitUntil(condition: () => boolean, timeout = 2000): Promise<void> {
    const start = Date.now()
    while (!condition()) {
        if (Date.now() - start > timeout) throw new Error('timed out')
        await new Promise((r) => setTimeout(r, 5))
    }
}

describe('A vault’s comments', () => {
    const REVIEW = [
        '# Review',
        '',
        '![[Plan#:~:text=ship%20it]]',
        'Which release?',
        '',
        '![[Other#^x]]',
        'Not about the plan.',
        '',
    ].join('\n')
    const NOTES = {
        'projects/Plan.md': '# Plan\n\nWe ship it. ^abc\n\n![[#^abc]]\nA note on itself.\n',
        'reviews/2026-09-13.md': REVIEW,
        'journal.md': 'Today.\n\n![[Plan#^abc]]\nDone?\n\n![[Other]]\nAnd this one?\n',
        'Other.md': '# Other\n',
    }

    it('are found by the document they are about, wherever they are written, and in the document that holds them', async () => {
        const vault = await Vault.open(memoryVfs(NOTES), { watch: false })
        const about = await vault.comments.about('projects/Plan.md')
        expect(about.map((r) => [r.source, r.line, r.link.fragment, r.body])).toEqual([
            ['journal.md', 3, '^abc', 'Done?'],
            ['reviews/2026-09-13.md', 3, ':~:text=ship%20it', 'Which release?'],
        ])
        // A document's own references are not repeated as being about it.
        expect(about.some((r) => r.source === 'projects/Plan.md')).toBe(false)
        expect((await vault.comments.about('Other.md')).map((r) => [r.source, r.body])).toEqual([
            ['journal.md', 'And this one?'],
            ['reviews/2026-09-13.md', 'Not about the plan.'],
        ])
        expect((await vault.comments.in('reviews/2026-09-13.md')).map((r) => [r.source, r.link.target, r.body])).toEqual([
            ['reviews/2026-09-13.md', 'Plan', 'Which release?'],
            ['reviews/2026-09-13.md', 'Other', 'Not about the plan.'],
        ])
        expect((await vault.comments.in('projects/Plan.md')).map((r) => r.body)).toEqual(['A note on itself.'])
        expect(await vault.comments.in('Other.md')).toEqual([])
    })

    it('follow the documents they are in and about through renames', async () => {
        const vault = await Vault.open(memoryVfs(NOTES), { watch: false })
        await vault.rename('reviews/2026-09-13.md', 'reviews/done.md')
        await vault.rename('projects/Plan.md', 'Plan-2026.md')
        const about = await vault.comments.about('Plan-2026.md')
        expect(about.map((r) => r.source)).toEqual(['journal.md', 'reviews/done.md'])
        // The links were rewritten to keep pointing at the plan.
        expect(about[0].link).toEqual({ target: 'Plan-2026', fragment: '^abc', alias: null })
        expect(about[1].link).toEqual({ target: 'Plan-2026', fragment: ':~:text=ship%20it', alias: null })
        expect(await vault.fs.readFile('reviews/done.md')).toBe(REVIEW.replace('![[Plan#', '![[Plan-2026#'))
    })

    it('are changed where they live, and not over a change made meanwhile', async () => {
        const vault = await Vault.open(memoryVfs(NOTES), { watch: false })
        const [, review] = await vault.comments.about('projects/Plan.md')
        const next = { link: review.link, body: 'Which release?\n\nThe next one, then.' }
        const written = await vault.comments.update(review, next)
        expect(await vault.fs.readFile('reviews/2026-09-13.md')).toBe(
            REVIEW.replace('![[Plan#:~:text=ship%20it]]\nWhich release?', '![[Plan#:~:text=ship%20it]]\n\nWhich release?\n\nThe next one, then.'),
        )
        expect(written).toMatchObject({ ...next, source: 'reviews/2026-09-13.md', line: 3 })
        expect(written!.text).toBe('![[Plan#:~:text=ship%20it]]\n\nWhich release?\n\nThe next one, then.')
        // The index has the new text.
        expect((await vault.comments.about('projects/Plan.md'))[1].body).toBe(next.body)
        // The old reading is stale now.
        await expect(vault.comments.update(review, null)).rejects.toThrow(/changed since it was read/)
        // The link can change too: what the comment is about.
        const moved = await vault.comments.update(written!, { link: { target: 'Plan', fragment: '^abc', alias: null }, body: 'Moved.' })
        expect(moved?.link).toEqual({ target: 'Plan', fragment: '^abc', alias: null })
        // Removed, with the note otherwise as it was.
        await vault.comments.update(moved!, null)
        expect(await vault.fs.readFile('reviews/2026-09-13.md')).toBe(REVIEW.split('\n').filter((_, i) => i !== 2 && i !== 3 && i !== 4).join('\n'))
        expect((await vault.comments.about('projects/Plan.md')).map((r) => r.source)).toEqual(['journal.md'])
    })

    it('remove the document when its last reference goes and nothing else is left', async () => {
        const vault = await Vault.open(memoryVfs({ ...NOTES, 'lone.md': '\n![[Plan]]\nOnly this.\n\n' }), { watch: false })
        await vault.versions.head('lone.md')
        const [lone] = await vault.comments.in('lone.md')
        expect(await vault.comments.update(lone, null)).toBeNull()
        expect(await vault.fs.exists('lone.md')).toBe(false)
        expect(vault.paths()).not.toContain('lone.md')
        expect(await vault.versions.history('lone.md')).toEqual([])
        // A document with anything else in it stays.
        const [entry] = await vault.comments.about('Other.md')
        await vault.comments.update(entry, null)
        expect(await vault.fs.readFile('journal.md')).toBe('Today.\n\n![[Plan#^abc]]\nDone?\n')
    })

    it('apply two changes asked for at once to one note, one after the other', async () => {
        const vault = await Vault.open(memoryVfs(NOTES), { watch: false })
        const plan = (await vault.comments.about('projects/Plan.md')).find((r) => r.source.startsWith('reviews/'))!
        const other = (await vault.comments.about('Other.md')).find((r) => r.source.startsWith('reviews/'))!
        await Promise.all([
            vault.comments.update(plan, { link: plan.link, body: 'Which release? Resolved.' }),
            vault.comments.update(other, { link: other.link, body: 'Not about the plan. Resolved.' }),
        ])
        const text = await vault.fs.readFile('reviews/2026-09-13.md')
        expect(text).toContain('Which release? Resolved.')
        expect(text).toContain('Not about the plan. Resolved.')
    })
})

describe.each(stores)('a file’s history goes with the file (%s)', (_, make) => {
    it('is removed with the file', async () => {
        const vault = await Vault.open(await make({ 'a.md': '# A', 'b.md': '# B' }), { watch: false })
        const head = (await vault.versions.head('a.md'))!
        await vault.versions.put('a.md', head.id, '# A, again')
        await vault.versions.head('b.md')
        await vault.files.remove('a.md')
        expect(vault.paths()).toEqual(['b.md'])
        expect(await vault.versions.history('a.md')).toEqual([])
        expect(await vault.versions.history('b.md')).toHaveLength(1)
    })

    it('follows a rename onto a name whose removed file left its log, and the index with it', async () => {
        const store = await make({ 'a.md': '# A', 'b.md': '# B', 'c.md': 'See [[a]].' })
        const vault = await Vault.open(store, { watch: false })
        const a = (await vault.versions.head('a.md'))!
        await vault.versions.head('b.md')
        // Removed by something outside the vault: the log stays.
        await store.unlink('b.md')
        await vault.rebuild()
        expect(await vault.rename('a.md', 'b.md')).toBe(1)
        expect(await store.readFile('c.md')).toBe('See [[b]].')
        expect(vault.paths()).toEqual(['b.md', 'c.md'])
        expect((await vault.links.backlinks('b.md')).map((l) => l.source)).toEqual(['c.md'])
        expect((await vault.versions.history('b.md')).map((v) => v.id)).toEqual([a.id])
    })

    it('stays where it was when the store cannot rename the file', async () => {
        const store = await make({ 'a.md': '# A', 'c.md': 'See [[a]].' })
        const failing: VfsInterface = {
            ...store,
            rename: async (from, to) => {
                if (normalizePath(from) === 'a.md') throw Object.assign(new Error('EACCES: a.md'), { code: 'EACCES' })
                return store.rename(from, to)
            },
        }
        const vault = await Vault.open(failing, { watch: false })
        const head = (await vault.versions.head('a.md'))!
        await expect(vault.rename('a.md', 'b.md')).rejects.toThrow(/EACCES/)
        expect(await store.exists('a.md')).toBe(true)
        expect(await store.readFile('c.md')).toBe('See [[a]].')
        expect(vault.paths()).toEqual(['a.md', 'c.md'])
        expect((await vault.versions.history('a.md')).map((v) => v.id)).toEqual([head.id])
        expect(await vault.versions.history('b.md')).toEqual([])
        // And a write on that version is still on the head.
        expect((await vault.versions.put('a.md', head.id, '# A2')).ok).toBe(true)
    })
})

describe('The version log in a vault', () => {
    it('keeps its records in .vault, out of the vault’s index', async () => {
        const vault = await Vault.open(memoryVfs({ 'a.md': '# A' }), { watch: false })
        const head = (await vault.versions.head('a.md')) as FileVersion
        await vault.versions.put('a.md', head.id, '# A, again')
        expect(await vault.fs.exists('.vault/versions')).toBe(true)
        expect(vault.paths()).toEqual(['a.md'])
        // A write through the log reaches the index like any other.
        expect((await vault.search.search('again')).map((h) => h.path)).toEqual(['a.md'])
    })

    it('follows a file the vault renames', async () => {
        const vault = await Vault.open(memoryVfs({ 'a.md': '# A', 'b.md': 'See [[a]].' }), { watch: false })
        const head = (await vault.versions.head('a.md'))!
        await vault.rename('a.md', 'c.md')
        const next = await vault.versions.put('c.md', head.id, '# C')
        expect(next.ok).toBe(true)
        expect((await vault.versions.history('c.md')).map((v) => v.path)).toEqual(['c.md', 'a.md'])
    })
})
