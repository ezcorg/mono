// SPDX-License-Identifier: AGPL-3.0-only
import { afterAll, describe, expect, it } from 'vitest'
import { browserVfs, idbVfs, openIdbVault, opfsBucket, opfsVfs, removeIdbVault, removeOpfsBucket, type Backend } from './index.js'
import { peer, type Peer } from '../remote.js'
import { memoryVfs } from '../memory.js'
import { takeSnapshot } from '../snapshot.js'
import { clearVault, exportVault, importVault } from '../archive.js'
import { describeVfs } from '../testing/conformance.js'

let n = 0
const run = Date.now().toString(36)
const buckets: string[] = []
/** A bucket of its own for each vault a test opens. */
const fresh = (label: string) => {
    const name = `test-${run}-${label}-${n++}`
    buckets.push(name)
    return name
}

afterAll(async () => {
    await Promise.all(buckets.flatMap((name) => [removeOpfsBucket(name), removeIdbVault(name)]))
})

// First, while no page of this origin has opened a vault: which page lends
// the store is then known, and the failover can be watched happening.
describe('The origin’s broker', () => {
    /** A page of this origin in an iframe, driven over a port. `hosted`
     *  says whether it has started a store worker (lent one to the broker). */
    async function page(): Promise<{ frame: HTMLIFrameElement; call: Peer['call'] }> {
        const index = new URL('./index.ts', import.meta.url).href
        const remote = new URL('../remote.ts', import.meta.url).href
        const frame = document.createElement('iframe')
        frame.srcdoc = `<script type="module">
            let hosted = false
            const Original = Worker
            window.Worker = class extends Original {
                constructor(...args) { super(...args); hosted = true }
            }
            const { browserVfs } = await import(${JSON.stringify(index)})
            const { peer } = await import(${JSON.stringify(remote)})
            const vaults = new Map()
            const heard = []
            window.addEventListener('message', (event) => {
                peer(event.ports[0], {
                    hosted: () => hosted,
                    open: async (name) => { vaults.set(name, await browserVfs(name)) },
                    read: (name, path) => vaults.get(name).readFile(path),
                    write: (name, path, text) => vaults.get(name).writeFile(path, text),
                    watch: (name) => {
                        void (async () => {
                            for await (const e of vaults.get(name).watch('', { signal: new AbortController().signal })) heard.push(e.filename)
                        })()
                    },
                    heard: () => heard,
                })
            })
            parent.postMessage('loaded', '*')
        </script>`
        const loaded = new Promise<void>((resolve) => {
            const onMessage = (event: MessageEvent) => {
                if (event.source !== frame.contentWindow || event.data !== 'loaded') return
                window.removeEventListener('message', onMessage)
                resolve()
            }
            window.addEventListener('message', onMessage)
        })
        document.body.append(frame)
        await loaded
        const { port1, port2 } = new MessageChannel()
        frame.contentWindow!.postMessage('port', '*', [port2])
        const control = peer(port1)
        return { frame, call: control.call }
    }

    it('keeps a vault going when the page lending the store closes', async () => {
        const name = fresh('failover')
        const a = await page()
        await a.call('open', name)
        // Opening is lazy: the first call is what has the broker ask for a store.
        await a.call('write', name, 'from-a.md', 'a')
        const b = await page()
        await b.call('open', name)
        expect(await a.call('hosted')).toBe(true)
        expect(await b.call('hosted')).toBe(false)

        await b.call('write', name, 'before.md', 'written through a’s store')
        expect(await a.call('read', name, 'before.md')).toBe('written through a’s store')
        await b.call('watch', name)
        await b.call('write', name, 'heard-1.md', '1')
        await until(async () => ((await b.call('heard')) as string[]).includes('heard-1.md'))

        a.frame.remove()

        // b lends the next store, and its files and its watch carry on.
        expect(await b.call('read', name, 'before.md')).toBe('written through a’s store')
        expect(await b.call('hosted')).toBe(true)
        await b.call('write', name, 'heard-2.md', '2')
        await until(async () => ((await b.call('heard')) as string[]).includes('heard-2.md'))
        b.frame.remove()
    })
})

it('an OPFS folder lists no working copy of a file being written', async () => {
    const bucket = await opfsBucket(fresh('swap'))
    const fs = opfsVfs(bucket)
    await fs.writeFile('a.md', 'a')
    const writable = await (await bucket.getFileHandle('a.md')).createWritable()
    await writable.write('b')
    expect((await fs.readDir('/')).map(([name]) => name)).toEqual(['a.md'])
    await writable.abort()
})

describeVfs('opfs (this thread)', async () => opfsVfs(await opfsBucket(fresh('opfs'))))

describe('The OPFS store', () => {
    it('renames a file onto itself without waiting on itself', async () => {
        const fs = opfsVfs(await opfsBucket(fresh('self-rename')))
        await fs.writeFile('same.md', 'kept')
        await fs.rename('same.md', 'same.md')
        expect(await fs.readFile('same.md')).toBe('kept')
    })
})
// The workers with each store forced, whatever this engine's default.
for (const backend of ['opfs', 'indexeddb'] as const) {
    describeVfs(`browser (broker and store workers, ${backend})`, () => browserVfs(fresh(`browser-${backend}`), { backend }), {
        transactional: backend === 'indexeddb',
    })
    describeBrowserVaults(backend)
}

/** The vault straight from its store, bypassing the workers. */
async function direct(name: string, backend: Backend) {
    if (backend === 'opfs') return opfsVfs(await opfsBucket(name))
    return idbVfs(await openIdbVault(name))
}

function describeBrowserVaults(backend: 'opfs' | 'indexeddb') {
    describe(`Browser vaults (${backend})`, () => {
        it('are one vault to every connection of a name: files and watches', async () => {
            const name = fresh(`shared-${backend}`)
            const one = await browserVfs(name, { backend })
            const two = await browserVfs(name, { backend })
            expect(one.backend).toBe(backend)
            const controller = new AbortController()
            const heard: string[] = []
            const watching = (async () => {
                for await (const event of one.watch('', { signal: controller.signal })) {
                    heard.push(event.filename)
                    if (event.filename === 'from-two.md') return
                }
            })()
            await two.writeFile('from-two.md', 'hello')
            await watching
            controller.abort()
            expect(await one.readFile('from-two.md')).toBe('hello')
            // Another name is another vault.
            expect(await (await browserVfs(fresh('other'), { backend })).exists('from-two.md')).toBe(false)
        })

        it('are vaults of their own in each store, under one name', async () => {
            const name = fresh(`two-stores-${backend}`)
            const other = backend === 'opfs' ? 'indexeddb' : 'opfs'
            const here = await browserVfs(name, { backend })
            await here.writeFile('a.md', 'here')
            const there = await browserVfs(name, { backend: other })
            expect(there.backend).toBe(other)
            expect(await there.exists('a.md')).toBe(false)
            await there.writeFile('a.md', 'there')
            expect(await here.readFile('a.md')).toBe('here')
            expect(await (await browserVfs(name, { backend })).readFile('a.md')).toBe('here')
        })

        it('hand a worker a port of its own', async () => {
            const fs = await browserVfs(fresh(`connect-${backend}`), { backend })
            await fs.writeFile('lib.ts', 'export {}')
            const { remoteVfs } = await import('../remote.js')
            const direct = remoteVfs(await fs.connect())
            expect(await direct.readFile('lib.ts')).toBe('export {}')
            await direct.batch([{ op: 'write', path: 'from-the-port.md', data: 'batched' }])
            expect(await fs.readFile('from-the-port.md')).toBe('batched')
        })

        it('let two workers write one file at once, each write whole', async () => {
            const fs = await browserVfs(fresh(`two-workers-${backend}`), { backend })
            const size = 64 * 1024
            const workers = [1, 2].map(() => new Worker(new URL('../testing/writer.worker.ts', import.meta.url), { type: 'module' }))
            const results = await Promise.all(
                workers.map(async (worker, i) => {
                    const port = await fs.connect()
                    return new Promise<{ torn: number; reads: number }>((resolve, reject) => {
                        worker.onmessage = (event) => resolve(event.data)
                        worker.onerror = (event) => reject(new Error(event.message))
                        worker.postMessage({ port, path: 'contended.bin', fill: i + 1, size, rounds: 12 }, [port])
                    })
                }),
            )
            for (const worker of workers) worker.terminate()
            for (const { torn, reads } of results) {
                expect(reads).toBeGreaterThan(0)
                expect(torn).toBe(0)
            }
            const last = await fs.readBytes('contended.bin')
            expect(last.byteLength).toBe(size)
            expect(new Set(last).size).toBe(1)
        })

        it('open with a snapshot, as bytes or from a URL', async () => {
            const snapshot = await takeSnapshot(memoryVfs({ 'readme.md': '# Demo', 'img/dot.png': new Uint8Array([137, 80, 78, 71]) }))
            const fromBytes = await browserVfs(fresh(`snap-bytes-${backend}`), { snapshot, backend })
            expect(await fromBytes.readFile('readme.md')).toBe('# Demo')
            expect([...(await fromBytes.readBytes('img/dot.png'))]).toEqual([137, 80, 78, 71])

            const url = URL.createObjectURL(new Blob([snapshot as Uint8Array<ArrayBuffer>]))
            const name = fresh(`snap-url-${backend}`)
            const first = await browserVfs(name, { snapshot: url, backend })
            await first.writeFile('mine.md', 'kept')
            await first.writeFile('readme.md', 'edited')
            // Opening again with the same snapshot writes nothing: the edit stays.
            const again = await browserVfs(name, { snapshot: url, backend })
            expect(await again.readFile('readme.md')).toBe('edited')
            expect(await again.readFile('mine.md')).toBe('kept')
            // A changed snapshot is restored, over the edit, leaving the rest.
            const changed = await takeSnapshot(memoryVfs({ 'readme.md': '# Demo, again' }))
            const url2 = URL.createObjectURL(new Blob([changed as Uint8Array<ArrayBuffer>]))
            const third = await browserVfs(name, { snapshot: url2, backend })
            expect(await third.readFile('readme.md')).toBe('# Demo, again')
            expect(await third.readFile('mine.md')).toBe('kept')
            URL.revokeObjectURL(url)
            URL.revokeObjectURL(url2)
            // The same holds for bytes: the same bytes are not written twice.
            const bytesName = fresh(`snap-bytes-again-${backend}`)
            const one = await browserVfs(bytesName, { snapshot, backend })
            await one.writeFile('readme.md', 'edited')
            expect(await (await browserVfs(bytesName, { snapshot, backend })).readFile('readme.md')).toBe('edited')
            expect(await (await browserVfs(bytesName, { snapshot: changed, backend })).readFile('readme.md')).toBe('# Demo, again')
        })

        it('say how far a snapshot’s restore has come, and nothing when it is the one already there', async () => {
            const files: Record<string, string> = {}
            for (let i = 0; i < 60; i++) files[`n${i}.md`] = `# ${i}`
            const snapshot = await takeSnapshot(memoryVfs(files))
            const name = fresh(`snap-progress-${backend}`)
            const seen: { done: number; total: number }[] = []
            const fs = await browserVfs(name, { snapshot, backend, onProgress: ({ done, total }) => seen.push({ done, total }) })
            expect(await fs.readFile('n59.md')).toBe('# 59')
            expect(seen[0]).toEqual({ done: 0, total: 60 })
            expect(seen.at(-1)).toEqual({ done: 60, total: 60 })
            expect(seen.length).toBeGreaterThan(2)
            const again: unknown[] = []
            await browserVfs(name, { snapshot, backend, onProgress: (p) => again.push(p) })
            expect(again).toEqual([])
        })

        it('persist: a vault opened again finds its files', async () => {
            const name = fresh(`persist-${backend}`)
            await (await browserVfs(name, { backend })).writeFile('kept.md', 'still here')
            // Straight from the store, bypassing the workers.
            expect(await (await direct(name, backend)).readFile('kept.md')).toBe('still here')
        })
    })
}

describe('Switching stores by the archive (export, clear, switch, import)', () => {
    it('brings a vault from one store into the other, identical', async () => {
        for (const [from, to] of [['opfs', 'indexeddb'], ['indexeddb', 'opfs']] as const) {
            const name = fresh(`switch-${from}`)
            const source = await browserVfs(name, { backend: from })
            await source.batch([
                { op: 'mkdir', path: 'notes/deep' },
                { op: 'mkdir', path: '.vault/versions/notes' },
                { op: 'write', path: 'notes/a.md', data: '# A\n' },
                { op: 'write', path: 'notes/deep/b.bin', data: new Uint8Array([0, 255, 7]) },
                { op: 'write', path: '.vault/versions/notes/HEAD', data: 'abc' },
                { op: 'mkdir', path: 'empty' },
            ])
            const zip = await exportVault(source)
            await clearVault(source)
            expect(await source.readDir('')).toEqual([])
            // The same name in the other store: a vault of its own, empty.
            const target = await browserVfs(name, { backend: to })
            expect(await target.readDir('')).toEqual([])
            expect(target.backend).toBe(to)
            await importVault(target, zip)
            expect([...(await exportVault(target))]).toEqual([...zip])
        }
    })
})

async function until(condition: () => Promise<boolean>, timeout = 3000): Promise<void> {
    const start = Date.now()
    while (!(await condition())) {
        if (Date.now() - start > timeout) throw new Error('timed out')
        await new Promise((r) => setTimeout(r, 20))
    }
}
