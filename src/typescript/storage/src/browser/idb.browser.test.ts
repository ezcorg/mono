// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The IndexedDB backend on this thread, and the choice of store
 * (`backends.ts`): run in Chromium and in Firefox (`vitest.firefox.config.ts`).
 */
import { afterAll, describe, expect, it } from 'vitest'
import { FileType } from '../vfs.js'
import { describeVfs } from '../testing/conformance.js'
import { idbVfs, idbName, openIdbVault, removeIdbVault } from './idb.js'
import { defaultBackend, isGecko, openVault, resolveBackend, vaultFileCount } from './backends.js'

let n = 0
const run = Date.now().toString(36)
const names: string[] = []
/** A vault name of its own for each test. */
const fresh = (label: string) => {
    const name = `idb-${run}-${label}-${n++}`
    names.push(name)
    return name
}
const dbs: IDBDatabase[] = []

afterAll(async () => {
    for (const db of dbs) db.close()
    await Promise.all(names.map((name) => removeIdbVault(name)))
})

describeVfs(
    'indexeddb (this thread)',
    async () => {
        const db = await openIdbVault(fresh('conformance'))
        dbs.push(db)
        return idbVfs(db)
    },
    { transactional: true },
)

describe('The IndexedDB store', () => {
    it('keeps a vault in a database of its own, across connections', async () => {
        const name = fresh('persist')
        const first = await openIdbVault(name)
        await idbVfs(first).writeFile('kept.md', 'still here')
        first.close()
        const second = await openIdbVault(name)
        dbs.push(second)
        expect(await idbVfs(second).readFile('kept.md')).toBe('still here')
        expect((await indexedDB.databases?.())?.some((db) => db.name === idbName(name)) ?? true).toBe(true)
    })

    it('moves a folder with everything in it, and refuses one into itself', async () => {
        const db = await openIdbVault(fresh('rename'))
        dbs.push(db)
        const fs = idbVfs(db)
        await fs.mkdir('a/b', { recursive: true })
        await fs.writeFile('a/b/c.md', 'c')
        await fs.writeFile('a0.md', 'a sibling whose name sorts right after the folder')
        await expect(fs.rename('a', 'a/b/inside')).rejects.toThrow()
        await fs.rename('a', 'z')
        expect(await fs.readFile('z/b/c.md')).toBe('c')
        expect(await fs.readFile('a0.md')).toBe('a sibling whose name sorts right after the folder')
        expect(await fs.exists('a')).toBe(false)
        expect(await fs.readDir('z')).toEqual([['b', FileType.Directory]])
    })
})

describe('Choosing a store', () => {
    it('is IndexedDB in Firefox and the OPFS elsewhere', () => {
        expect(isGecko('Mozilla/5.0 (X11; Linux x86_64; rv:155.0) Gecko/20100101 Firefox/155.0')).toBe(true)
        expect(isGecko('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36')).toBe(false)
        expect(isGecko('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15')).toBe(false)
        const firefox = isGecko()
        expect(defaultBackend()).toBe(firefox ? 'indexeddb' : 'opfs')
        expect(resolveBackend('auto')).toBe(defaultBackend())
        expect(resolveBackend(null)).toBe(defaultBackend())
        expect(resolveBackend('opfs')).toBe('opfs')
        expect(resolveBackend('indexeddb')).toBe('indexeddb')
    })

    it('opens a vault in the store asked for, leaving the other alone', async () => {
        const name = fresh('open')
        const idb = await openVault(name, 'indexeddb')
        await idb.writeFile('here.md', 'in IndexedDB')
        const opfs = await openVault(name, 'opfs')
        // Nothing moved: each store holds what was written into it.
        expect(await opfs.exists('here.md')).toBe(false)
        expect(await (await openVault(name, 'indexeddb')).readFile('here.md')).toBe('in IndexedDB')
        expect(await (await openVault(name, 'memory')).readDir('')).toEqual([])
        const root = await navigator.storage.getDirectory()
        await root.removeEntry(name, { recursive: true })
    })
})

describe('Counting a vault the other store holds', () => {
    it('counts files outside the settings, and creates nothing to ask', async () => {
        const name = fresh('count')
        expect(await vaultFileCount(name, 'indexeddb')).toBe(0)
        expect(await vaultFileCount(name, 'opfs')).toBe(0)
        if (typeof indexedDB.databases === 'function') expect((await indexedDB.databases()).some((db) => db.name === idbName(name))).toBe(false)
        const root = await navigator.storage.getDirectory()
        expect(await root.getDirectoryHandle(name).then(() => true, () => false)).toBe(false)
        for (const backend of ['indexeddb', 'opfs'] as const) {
            const fs = await openVault(name, backend)
            await fs.batch!([
                { op: 'mkdir', path: 'notes' },
                { op: 'mkdir', path: '.settings/theo' },
                { op: 'write', path: 'notes/a.md', data: 'a' },
                { op: 'write', path: 'b.md', data: 'b' },
                { op: 'write', path: '.settings/theo/global.yaml', data: 's' },
            ])
            expect(await vaultFileCount(name, backend)).toBe(2)
        }
        await root.removeEntry(name, { recursive: true })
    })
})
