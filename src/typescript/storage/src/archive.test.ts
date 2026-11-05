// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest'
import { memoryVfs } from './memory.js'
import { FileType, type VfsInterface } from './vfs.js'
import { NOT_EMPTY, clearVault, crc32, exportVault, importBlockers, importVault, readZip, vaultContents, vaultEntries, writeZip } from './archive.js'
import { VersionLog } from './versions.js'

/** A vault with a bit of everything: notes, bytes, an empty folder, the
 *  version log, settings, comments, a name outside ASCII. */
async function sample(): Promise<VfsInterface> {
    const fs = memoryVfs({
        'notes/plan.md': '# Plan\n\nShip it.\n',
        'notes/café ✓.md': 'accents',
        'img/dot.png': new Uint8Array(Array.from({ length: 300 }, (_, i) => (i * 37) % 256)),
        'comments/plan/theo 2026-10-30 12.00.md': '![[plan]]\nWhen?\n',
        '.settings/theo/global.yaml': 'editor:\n  measure: 40\n',
        'big.txt': 'repeated line\n'.repeat(500),
        'empty.md': '',
    })
    await fs.mkdir('drafts/empty', { recursive: true })
    const log = new VersionLog(fs)
    await log.put('notes/plan.md', (await log.head('notes/plan.md'))!.id, '# Plan\n\nShip it, now.\n')
    return fs
}

async function everything(fs: VfsInterface): Promise<[string, string | number[]][]> {
    return (await vaultEntries(fs)).map((e) => [e.path, e.kind === 'dir' ? 'dir' : [...e.data]])
}

describe('A vault archive', () => {
    it('round-trips every file and folder, byte for byte', async () => {
        const source = await sample()
        const zip = await exportVault(source)
        const target = memoryVfs()
        expect(await importVault(target, zip)).toBe((await vaultEntries(source)).filter((e) => e.kind === 'file').length)
        expect(await everything(target)).toEqual(await everything(source))
        expect(await target.exists('drafts/empty')).toBe(true)
        // The version log came too, and reads as it did.
        expect((await new VersionLog(target).history('notes/plan.md')).length).toBe(2)
    })

    it('exports an identical vault to identical bytes', async () => {
        const one = await sample()
        const zip = await exportVault(one)
        const two = memoryVfs()
        await importVault(two, zip)
        expect([...(await exportVault(two))]).toEqual([...zip])
    })

    it('is a zip any tool reads: names in UTF-8, deflated where that is smaller, folders as entries', async () => {
        const zip = await exportVault(await sample())
        expect([...zip.subarray(0, 4)]).toEqual([0x50, 0x4b, 0x03, 0x04])
        const entries = await readZip(zip)
        expect(entries.find((e) => e.path === 'notes/café ✓.md')?.kind).toBe('file')
        expect(entries.find((e) => e.path === 'drafts/empty')?.kind).toBe('dir')
        // Repeated text is much smaller packed (7,000 bytes of it here).
        const text = new TextEncoder().encode('repeated line\n'.repeat(500))
        expect((await writeZip([{ path: 'big.txt', kind: 'file', data: text }])).byteLength).toBeLessThan(400)
        expect(crc32(new TextEncoder().encode('The quick brown fox jumps over the lazy dog'))).toBe(0x414fa339)
    })

    it('refuses an archive that is not one, broken, or reaching outside the vault', async () => {
        await expect(readZip(new TextEncoder().encode('not a zip at all, nothing like one'))).rejects.toMatchObject({ code: 'EBADARCHIVE' })
        const zip = await writeZip([{ path: 'a.md', kind: 'file', data: new TextEncoder().encode('hello') }])
        const broken = zip.slice()
        broken[30 + 'a.md'.length] ^= 0xff // the first byte of the file's data
        await expect(readZip(broken)).rejects.toThrow(/do not check out/)
        const outside = await writeZip([{ path: '../escape.md', kind: 'file', data: new Uint8Array([1]) }])
        await expect(readZip(outside)).rejects.toThrow(/outside the vault/)
        const rooted = await writeZip([{ path: '/etc/passwd', kind: 'file', data: new Uint8Array([1]) }])
        await expect(readZip(rooted)).rejects.toThrow(/outside the vault/)
    })

    it('imports only into an empty vault, saying what is there', async () => {
        const zip = await exportVault(await sample())
        const busy = memoryVfs({ 'mine.md': 'mine', 'other.md': 'other' })
        const error = await importVault(busy, zip).then(
            () => null,
            (e: Error & { code?: string }) => e,
        )
        expect(error?.code).toBe(NOT_EMPTY)
        expect(error?.message).toMatch(/holds 2 files \(mine\.md, other\.md\)/)
        // Notes first, hidden files after, and said before any archive is read.
        const mixed = memoryVfs({ '.test.1.js': 'x', '.vault/snapshot': '{}', 'notes/plan.md': 'p', '.settings/a.yaml': 's' })
        expect(await importBlockers(mixed, { ignore: (p) => p.startsWith('.settings/') })).toEqual(['notes/plan.md', '.test.1.js', '.vault/snapshot'])
        expect(await busy.exists('notes/plan.md')).toBe(false)
        // What the caller passes over does not count, and is replaced.
        const settingsOnly = memoryVfs({ '.settings/schema.json': '{}', '.settings/theo/global.yaml': 'old' })
        await importVault(settingsOnly, zip, { ignore: (p) => p.startsWith('.settings/') })
        expect(await settingsOnly.readFile('.settings/theo/global.yaml')).toBe('editor:\n  measure: 40\n')
        // One the archive does not carry goes: the vault is the archive's.
        expect(await settingsOnly.exists('.settings/schema.json')).toBe(false)
        // Folders alone are empty enough.
        const folders = memoryVfs()
        await folders.mkdir('left/over', { recursive: true })
        await importVault(folders, zip)
        expect(await folders.readFile('notes/plan.md')).toBe('# Plan\n\nShip it, now.\n')
    })

    it('takes an archive with no folder entries (as Python, `zip -D` and Rust write them)', async () => {
        const zip = await writeZip([
            { path: 'notes/deep/a.md', kind: 'file', data: new TextEncoder().encode('a') },
            { path: 'notes/b.md', kind: 'file', data: new TextEncoder().encode('b') },
            { path: 'top.md', kind: 'file', data: new TextEncoder().encode('t') },
        ])
        const fs = memoryVfs()
        expect(await importVault(fs, zip)).toBe(3)
        expect(await fs.readFile('notes/deep/a.md')).toBe('a')
        expect(await fs.readFile('notes/b.md')).toBe('b')
        // In batches of one file each, the folders made in earlier ones.
        const small = memoryVfs()
        const progress: string[] = []
        expect(await importVault(small, zip, { batchFiles: 1, onProgress: (n, of) => progress.push(`${n}/${of}`) })).toBe(3)
        expect(progress).toEqual(['0/3', '1/3', '2/3', '3/3', '3/3'])
        expect(await small.readFile('notes/deep/a.md')).toBe('a')
    })

    it('removes the passed-over files the archive does not carry', async () => {
        const zip = await exportVault(memoryVfs({ 'a.md': 'a', '.settings/theo/global.yaml': 'from the archive' }))
        const fs = memoryVfs({ '.settings/theo/global.yaml': 'stale', '.settings/theo/devices/d1.yaml': 'storage:\n  backend: indexeddb\n' })
        await importVault(fs, zip, { ignore: (p) => p.startsWith('.settings/') })
        expect(await fs.readFile('.settings/theo/global.yaml')).toBe('from the archive')
        expect(await fs.exists('.settings/theo/devices/d1.yaml')).toBe(false)
        expect([...(await exportVault(fs))]).toEqual([...zip])
    })

    it('is cleared away whole, after counting what goes', async () => {
        const fs = await sample()
        await fs.writeFile('.test.1.js', 'a stand-in')
        const contents = await vaultContents(fs)
        expect(contents).toMatchObject({ documents: 6, settings: 1, comments: 1, hidden: 1 })
        expect(contents.versions).toBeGreaterThan(0)
        expect(contents.files).toBe(contents.documents + contents.versions + contents.settings + contents.hidden)
        expect(await clearVault(fs)).toBe(contents.files)
        expect(await fs.readDir('')).toEqual([])
        // Then it takes an import.
        await importVault(fs, await exportVault(await sample()))
        expect((await fs.readDir('')).map(([name, type]) => [name, type === FileType.Directory])).toContainEqual(['notes', true])
    })
})
