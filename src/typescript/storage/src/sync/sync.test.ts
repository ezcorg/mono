// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest'
import { blake3 } from '@noble/hashes/blake3'
import { bytesToHex } from '@noble/hashes/utils'
import { decodeCbor, encodeCbor } from '../cbor.js'
import { memoryVfs } from '../memory.js'
import { isHidden, normalizePath } from '../path.js'
import { peer, streaming, type PortLike } from '../remote.js'
import { walk, type VfsInterface } from '../vfs.js'
import { VersionLog, versionId, type Signer, type Verifier, type VersionLogOptions } from '../versions.js'
import { framedPort, MAX_FRAME, type ByteStream } from './framing.js'
import { serveSync, sync } from './protocol.js'
import { replicate } from './replicate.js'
import { memoryNetwork, messageChannelTransport } from './transport.js'

const encoder = new TextEncoder()
const hex = (bytes: Uint8Array) => bytesToHex(blake3(bytes))

// ── Replicas ─────────────────────────────────────────────────────────────────

/** A device key for tests: the signature is a keyed hash, the verifier
 *  knows every device's key. Not cryptography; the shape is the point. */
const keys: Record<string, string> = { alice: 'k-alice', bob: 'k-bob', carol: 'k-carol', mallory: 'k-mallory' }
const mac = (key: string, bytes: Uint8Array) => blake3(new Uint8Array([...encoder.encode(key), ...bytes]))
const signer = (id: string, key = keys[id]): Signer => ({ id, sign: async (bytes) => mac(key, bytes) })
const verifier: Verifier = {
    verify: (author, bytes, signature) => !!keys[author] && bytesToHex(mac(keys[author], bytes)) === bytesToHex(signature),
}

function replica(name: string, files: Record<string, string> = {}, options: VersionLogOptions = {}) {
    const fs = memoryVfs(files)
    return { fs, log: new VersionLog(fs, { signer: signer(name), verifier, ...options }) }
}

/** The log has seen every file (as a vault does when it opens). */
async function observeAll(log: VersionLog) {
    for (const path of await files(log.fs)) await log.head(path)
}

async function files(fs: VfsInterface): Promise<string[]> {
    const out: string[] = []
    for await (const rooted of walk(fs, '/')) {
        const path = normalizePath(rooted)
        if (!isHidden(path)) out.push(path)
    }
    return out.sort()
}

/** What two replicas must agree on: the files, each path's head, and each
 *  file's history. */
async function state(log: VersionLog) {
    const out: Record<string, { text: string; head: string | null; history: string[] }> = {}
    for (const path of await files(log.fs)) {
        out[path] = {
            text: await log.fs.readFile(path),
            head: (await log.head(path))?.id ?? null,
            history: (await log.history(path)).map((v) => v.id),
        }
    }
    return out
}

/** A port to `log`, served on the other end of a channel. */
function portTo(log: VersionLog): PortLike {
    const { port1, port2 } = new MessageChannel()
    serveSync(log, port2)
    return port1
}

/** `port`, counting what it sends and receives (bytes as CBOR, what a byte
 *  transport would carry). */
function counted(port: PortLike) {
    const count = { messages: 0, bytes: 0 }
    const wrapped: PortLike = {
        postMessage(message, transfer) {
            count.messages++
            count.bytes += encodeCbor(message).length
            port.postMessage(message, transfer)
        },
        addEventListener(type, listener) {
            if (type !== 'message') return port.addEventListener(type, listener)
            const counting = (event: MessageEvent) => {
                count.messages++
                count.bytes += encodeCbor(event.data).length
                listener(event)
            }
            ;(listener as { counting?: unknown }).counting = counting
            port.addEventListener(type, counting)
        },
        removeEventListener(type, listener) {
            port.removeEventListener(type, ((listener as { counting?: (event: MessageEvent) => void }).counting ?? listener) as never)
        },
        start: () => port.start?.(),
        close: () => port.close?.(),
    }
    return { port: wrapped, count }
}

/** `port`, hanging up after it has sent `limit` messages. */
function cutAfter(port: PortLike, limit: number): PortLike {
    let sent = 0
    return {
        postMessage(message, transfer) {
            if (++sent > limit) return port.close?.()
            port.postMessage(message, transfer)
        },
        addEventListener: (type, listener) => port.addEventListener(type, listener),
        removeEventListener: (type, listener) => port.removeEventListener(type, listener),
        start: () => port.start?.(),
        close: () => port.close?.(),
    }
}

/** Every logged path's file is what its head says. */
async function consistent(log: VersionLog) {
    for (const path of await log.paths()) {
        const head = await log.version(path, (await log.fs.readFile(`.vault/versions/${path}/HEAD`).catch(() => '')).trim())
        const exists = await log.fs.exists(path)
        if (!head) expect(exists, `${path} has no head`).toBe(false)
        else expect(hex(await log.fs.readBytes(path)), path).toBe(head.content)
    }
}

// ── The log's new records ────────────────────────────────────────────────────

describe('What replication needs of the log', () => {
    it('keeps a plain version’s id as it always was, so an old log opens and syncs', async () => {
        const v = { content: 'c'.repeat(64), path: 'a.md', parents: ['p'.repeat(64)] }
        expect(versionId(v)).toBe(hex(encoder.encode(['ezco-version', v.content, v.path, ...v.parents].join('\n'))))
        // A log written by hand the old way.
        const bytes = encoder.encode('old')
        const content = hex(bytes)
        const id = hex(encoder.encode(['ezco-version', content, 'a.md'].join('\n')))
        const fs = memoryVfs({ 'a.md': 'old' })
        await fs.mkdir(`.vault/objects/${content.slice(0, 2)}`, { recursive: true })
        await fs.writeBytes(`.vault/objects/${content.slice(0, 2)}/${content}`, bytes)
        await fs.mkdir('.vault/versions/a.md', { recursive: true })
        await fs.writeFile(`.vault/versions/a.md/${id}.json`, JSON.stringify({ id, content, parents: [], path: 'a.md', time: 1, size: 3 }))
        await fs.writeFile('.vault/versions/a.md/HEAD', id)
        const old = new VersionLog(fs)
        expect((await old.head('a.md'))?.id).toBe(id)
        const other = replica('bob')
        await sync(other.log, portTo(old))
        expect(await other.fs.readFile('a.md')).toBe('old')
        expect((await other.log.head('a.md'))?.id).toBe(id)
    })

    it('records a delete as a tombstone on the head, so the history ends with it', async () => {
        const { fs, log } = replica('alice', { 'a.md': 'A' })
        const a = (await log.head('a.md'))!
        await fs.unlink('a.md')
        await log.remove('a.md')
        const all = await log.versions('a.md')
        expect(all.find((v) => v.deleted)).toMatchObject({ parents: [a.id], author: 'alice', content: '' })
        expect(await log.history('a.md')).toEqual([])
    })

    it('does not take a missing file for a delete: only `remove` records one', async () => {
        const { fs, log } = replica('alice', { 'a.md': 'A' })
        const a = (await log.head('a.md'))!
        await fs.unlink('a.md')
        expect(await log.head('a.md')).toBeNull()
        expect((await log.versions('a.md')).some((v) => v.deleted)).toBe(false)
        // Saved back (a delete-then-rename save): the same history goes on.
        await fs.writeFile('a.md', 'A, saved')
        expect((await log.head('a.md'))!.parents).toEqual([a.id])
    })

    it('records a move at both ends, and a write on the moved version is still current', async () => {
        const { fs, log } = replica('alice', { 'notes/plan.md': 'v1' })
        const v1 = (await log.head('notes/plan.md'))!
        await log.move('notes/plan.md', 'archive/plan.md', {
            rename: async () => {
                await fs.mkdir('archive', { recursive: true })
                await fs.rename('notes/plan.md', 'archive/plan.md')
            },
        })
        const moved = (await log.head('archive/plan.md'))!
        expect(moved).toMatchObject({ from: 'notes/plan.md', parents: [v1.id], content: v1.content })
        expect((await log.versions('notes/plan.md')).find((v) => v.deleted)).toMatchObject({ movedTo: 'archive/plan.md', parents: [v1.id] })
        expect((await log.put('archive/plan.md', v1.id, 'v2')).ok).toBe(true)
    })

    it('changes nothing when the file cannot be moved', async () => {
        const { fs, log } = replica('alice', { 'a.md': 'A' })
        const a = (await log.head('a.md'))!
        await expect(log.move('a.md', 'b.md', { rename: () => Promise.reject(new Error('EACCES')) })).rejects.toThrow('EACCES')
        expect(await log.versions('a.md')).toEqual([a])
        expect(await fs.exists('.vault/versions/b.md')).toBe(false)
    })
})

// ── Two replicas ─────────────────────────────────────────────────────────────

describe('Two replicas over a MessageChannel', () => {
    it('converge: files added, changed, deleted and moved on each side', async () => {
        const a = replica('alice', { 'a.md': 'A', 'b.md': 'B', 'notes/c.md': 'C' })
        const b = replica('bob', { 'd.md': 'D', 'e.md': 'E' })
        await observeAll(a.log)
        await observeAll(b.log)
        await sync(a.log, portTo(b.log))
        expect(await state(a.log)).toEqual(await state(b.log))
        expect(await files(b.fs)).toEqual(['a.md', 'b.md', 'd.md', 'e.md', 'notes/c.md'])

        // Each side changes things.
        await a.log.put('a.md', (await a.log.head('a.md'))!.id, 'A2')
        await a.fs.unlink('b.md')
        await a.log.remove('b.md')
        await a.log.move('notes/c.md', 'archive/c.md', {
            rename: async () => {
                await a.fs.mkdir('archive', { recursive: true })
                await a.fs.rename('notes/c.md', 'archive/c.md')
            },
        })
        await b.log.put('d.md', (await b.log.head('d.md'))!.id, 'D2')
        await b.log.put('f.md', null, 'F')
        await b.fs.unlink('e.md')
        await b.log.remove('e.md')

        // Either side may start.
        const report = await sync(b.log, portTo(a.log))
        expect(report.pulled.refused).toEqual([])
        expect(report.pushed.refused).toEqual([])
        const after = await state(a.log)
        expect(after).toEqual(await state(b.log))
        expect(Object.fromEntries(Object.entries(after).map(([p, s]) => [p, s.text]))).toEqual({
            'a.md': 'A2',
            'archive/c.md': 'C',
            'd.md': 'D2',
            'f.md': 'F',
        })
        // And a sync with nothing new applies nothing.
        const again = await sync(a.log, portTo(b.log))
        expect(again.pulled.applied + again.pushed.applied).toBe(0)
    })

    it('keep the same conflict copy on both when both changed one file on one parent', async () => {
        const a = replica('alice', { 'plan.md': 'base' })
        const b = replica('bob')
        await observeAll(a.log)
        await sync(b.log, portTo(a.log))
        const base = (await a.log.head('plan.md'))!.id
        const ours = await a.log.put('plan.md', base, 'from alice')
        const theirs = await b.log.put('plan.md', base, 'from bob')
        if (!ours.ok || !theirs.ok) throw new Error('expected writes')
        const report = await sync(a.log, portTo(b.log))
        const [winner, loser] = [ours.version, theirs.version].sort((x, y) => (x.id < y.id ? -1 : 1))
        const winnerText = winner === ours.version ? 'from alice' : 'from bob'
        const loserText = winner === ours.version ? 'from bob' : 'from alice'
        expect(await a.fs.readFile('plan.md')).toBe(winnerText)
        expect(await b.fs.readFile('plan.md')).toBe(winnerText)
        // One copy each side, the same name, the loser's bytes.
        const copiesA = (await files(a.fs)).filter((p) => p !== 'plan.md')
        const copiesB = (await files(b.fs)).filter((p) => p !== 'plan.md')
        expect(copiesA).toHaveLength(1)
        expect(copiesA).toEqual(copiesB)
        expect(copiesA[0]).toBe(`plan (conflict ${loser.id.slice(0, 6)}).md`)
        expect(await a.fs.readFile(copiesA[0])).toBe(loserText)
        expect(await b.fs.readFile(copiesA[0])).toBe(loserText)
        // Each side made it, from the same versions.
        expect(report.pulled.conflicts.map((c) => c.path)).toEqual(copiesA)
        expect(report.pushed.conflicts.map((c) => c.path)).toEqual(copiesA)
        expect(await state(a.log)).toEqual(await state(b.log))
        // The winner's head is unchanged where it won: a write on it is current.
        const head = (await a.log.head('plan.md'))!
        expect(head.id).toBe(winner.id)
        expect((await a.log.put('plan.md', winner.id, 'next')).ok).toBe(true)
    })

    it('let an edit made concurrently with a delete survive it', async () => {
        const a = replica('alice', { 'a.md': 'A' })
        const b = replica('bob')
        await observeAll(a.log)
        await sync(b.log, portTo(a.log))
        await a.fs.unlink('a.md')
        await a.log.remove('a.md')
        await b.log.put('a.md', (await b.log.head('a.md'))!.id, 'A, edited')
        await sync(a.log, portTo(b.log))
        expect(await a.fs.readFile('a.md')).toBe('A, edited')
        expect(await state(a.log)).toEqual(await state(b.log))
    })

    it('propagate a tombstone', async () => {
        const a = replica('alice', { 'a.md': 'A', 'keep.md': 'K' })
        const b = replica('bob')
        await observeAll(a.log)
        await sync(b.log, portTo(a.log))
        await a.fs.unlink('a.md')
        await a.log.remove('a.md')
        await sync(a.log, portTo(b.log))
        expect(await b.fs.exists('a.md')).toBe(false)
        expect((await b.log.versions('a.md')).some((v) => v.deleted && v.author === 'alice')).toBe(true)
        expect(await files(b.fs)).toEqual(['keep.md'])
    })

    it('propagate a move with its history, moving the file rather than writing it anew', async () => {
        const a = replica('alice', { 'notes/plan.md': 'v1' })
        const b = replica('bob')
        await observeAll(a.log)
        const v1 = (await a.log.head('notes/plan.md'))!
        await a.log.put('notes/plan.md', v1.id, 'v2')
        await sync(b.log, portTo(a.log))
        const events: string[] = []
        const watching = new AbortController()
        void (async () => {
            for await (const event of b.fs.watch('/', { signal: watching.signal })) events.push(`${event.eventType} ${event.filename}`)
        })()
        await a.log.move('notes/plan.md', 'archive/plan.md', {
            rename: async () => {
                await a.fs.mkdir('archive', { recursive: true })
                await a.fs.rename('notes/plan.md', 'archive/plan.md')
            },
        })
        await sync(a.log, portTo(b.log))
        watching.abort()
        expect(await files(b.fs)).toEqual(['archive/plan.md'])
        expect(await b.fs.readFile('archive/plan.md')).toBe('v2')
        const history = (await b.log.history('archive/plan.md')).map((v) => [v.path, v.id])
        expect(history).toEqual((await a.log.history('archive/plan.md')).map((v) => [v.path, v.id]))
        expect(history.map(([path]) => path)).toEqual(['notes/plan.md', 'notes/plan.md'])
        // The file itself moved: renamed, never written at its new path.
        expect(events.filter((e) => e.startsWith('change archive/plan.md'))).toEqual([])
        expect(await state(a.log)).toEqual(await state(b.log))
    })

    it('let a third replica joining late catch up through either', async () => {
        const a = replica('alice', { 'a.md': 'A' })
        const b = replica('bob', { 'b.md': 'B' })
        const c = replica('carol')
        await observeAll(a.log)
        await observeAll(b.log)
        await sync(a.log, portTo(b.log))
        await a.log.put('a.md', (await a.log.head('a.md'))!.id, 'A2')
        await sync(a.log, portTo(b.log))
        await sync(c.log, portTo(b.log))
        expect(await state(c.log)).toEqual(await state(a.log))
        expect(await c.log.history('a.md')).toHaveLength(2)
    })

    it('leave both consistent when a sync is cut off midway, and a second sync completes it', async () => {
        const a = replica('alice')
        const b = replica('bob')
        for (let i = 0; i < 40; i++) await a.log.put(`notes/${i}.md`, null, `note ${i}`)
        const { port1, port2 } = new MessageChannel()
        serveSync(b.log, port2)
        // Cut after the summary, the ids, the records and a few objects.
        await expect(sync(a.log, cutAfter(port1, 0))).rejects.toThrow()
        const { port1: p1, port2: p2 } = new MessageChannel()
        serveSync(a.log, p2, { batch: 8 })
        await expect(sync(b.log, cutAfter(p1, 5), { batch: 8 })).rejects.toThrow()
        await consistent(a.log)
        await consistent(b.log)
        const partly = (await files(b.fs)).length
        expect(partly).toBeGreaterThan(0)
        expect(partly).toBeLessThan(40)
        await sync(b.log, portTo(a.log))
        expect(await state(b.log)).toEqual(await state(a.log))
    })

    it('refuse a forged signature, and never forward it', async () => {
        const a = replica('alice', { 'a.md': 'A' })
        // Mallory signs as alice with a key that is not alice's.
        const mallory = replica('mallory', {}, { signer: signer('alice', 'not alice’s key') })
        const b = replica('bob')
        const c = replica('carol')
        await observeAll(a.log)
        await sync(mallory.log, portTo(a.log))
        await mallory.log.put('a.md', (await mallory.log.head('a.md'))!.id, 'forged')
        const refused: string[] = []
        const report = await sync(b.log, portTo(mallory.log), { onRefused: (r) => refused.push(`${r.at}: ${r.reason}`) })
        expect(refused).toEqual(['a.md: its signature does not verify'])
        expect(report.pulled.refused).toHaveLength(1)
        expect(await b.fs.readFile('a.md')).toBe('A')
        await sync(c.log, portTo(b.log))
        expect(await c.fs.readFile('a.md')).toBe('A')
        expect((await c.log.versions('a.md')).map((v) => v.author)).toEqual(['alice'])
    })

    it('refuse an unsigned version when signatures are required', async () => {
        const a = { fs: memoryVfs({ 'a.md': 'A' }), log: null as unknown as VersionLog }
        a.log = new VersionLog(a.fs)
        await a.log.head('a.md')
        const b = replica('bob', {}, { requireSignatures: true })
        const report = await sync(b.log, portTo(a.log))
        expect(report.pulled.refused.map((r) => r.reason)).toEqual(['it is not signed'])
        expect(await b.fs.exists('a.md')).toBe(false)
    })

    it('keep to a scope on both sides', async () => {
        const a = replica('alice', { 'notes/a.md': 'A', 'private/p.md': 'P', 'b.md': 'B' })
        const b = replica('bob')
        await observeAll(a.log)
        const { port1, port2 } = new MessageChannel()
        serveSync(a.log, port2, { paths: ['notes/', 'b.md'] })
        await sync(b.log, port1)
        expect(await files(b.fs)).toEqual(['b.md', 'notes/a.md'])
        // Asking for more does not reach past the other side's scope.
        const { port1: q1, port2: q2 } = new MessageChannel()
        serveSync(a.log, q2, { paths: ['notes/'] })
        const carol = replica('carol')
        await sync(carol.log, q1, { paths: ['private/'] })
        expect(await files(carol.fs)).toEqual([])
    })

    it('keep to a scope test asked each time, which may grow between exchanges', async () => {
        const a = replica('alice', { 'notes/a.md': 'A', 'notes/b.md': 'B', 'private/p.md': 'P' })
        const b = replica('bob')
        await observeAll(a.log)
        const covered = new Set(['notes/a.md'])
        const scope = (path: string) => covered.has(path)
        const { port1, port2 } = new MessageChannel()
        serveSync(a.log, port2, { scope })
        // Bob asks for everything; Alice answers only for what her test passes.
        const session = serveSync(b.log, port1)
        await session.sync()
        expect(await files(b.fs)).toEqual(['notes/a.md'])
        covered.add('notes/b.md')
        await session.sync()
        expect(await files(b.fs)).toEqual(['notes/a.md', 'notes/b.md'])
        session.close()
        // And on the side that accepts: offered more than its test passes,
        // it takes only that.
        const c = replica('carol')
        const { port1: q1, port2: q2 } = new MessageChannel()
        serveSync(a.log, q2)
        await sync(c.log, q1, { scope: (path) => path === 'notes/b.md' })
        expect(await files(c.fs)).toEqual(['notes/b.md'])
    })
})

// ── Transports ───────────────────────────────────────────────────────────────

/** Two byte streams joined in memory, delivering in arbitrary chunks: what
 *  an iroh bi-stream looks like to the framing. */
function bytePair(split = 7): [ByteStream, ByteStream] {
    const make = () => {
        const queue: Uint8Array[] = []
        let ended = false
        let wake: (() => void) | null = null
        return {
            push(chunk: Uint8Array) {
                queue.push(chunk)
                wake?.()
            },
            end() {
                ended = true
                wake?.()
            },
            async *read() {
                for (;;) {
                    if (queue.length) yield queue.shift()!
                    else if (ended) return
                    else await new Promise<void>((resolve) => (wake = resolve))
                }
            },
        }
    }
    const ab = make()
    const ba = make()
    const side = (inbox: ReturnType<typeof make>, outbox: ReturnType<typeof make>): ByteStream => ({
        write(chunk) {
            // Split across chunk boundaries, as a network would.
            for (let at = 0; at < chunk.length; at += split) outbox.push(chunk.slice(at, at + split))
        },
        readable: { [Symbol.asyncIterator]: () => inbox.read() },
        close() {
            outbox.end()
            inbox.end()
        },
    })
    return [side(ba, ab), side(ab, ba)]
}

describe('Transports', () => {
    it('drain a stream that takes its frames (transfers their buffers)', async () => {
        const [x, y] = bytePair(64 * 1024)
        // A worker port's `write`: the frame's buffer moves, and the
        // caller's array is left empty.
        const taking: ByteStream = {
            ...x,
            write(chunk) {
                const moved = structuredClone(chunk, { transfer: [chunk.buffer as ArrayBuffer] })
                return Promise.resolve(x.write(moved))
            },
        }
        const sender = framedPort(taking)
        const receiver = framedPort(y)
        const heard = new Promise((resolve) => receiver.addEventListener('message', (event) => resolve(event.data)))
        sender.postMessage({ bytes: new Uint8Array(2 * 1024 * 1024) })
        // Over the high water mark: `ready()` waits for the write, and
        // resolves once it is done whatever the stream did with the frame.
        await sender.ready!()
        expect(((await heard) as { bytes: Uint8Array }).bytes.length).toBe(2 * 1024 * 1024)
    })

    it('sync over a byte stream, framed as CBOR', async () => {
        const a = replica('alice', { 'a.md': 'A', 'img.bin': '' })
        await a.fs.writeBytes('img.bin', new Uint8Array([0, 255, 1, 254]))
        await observeAll(a.log)
        const b = replica('bob')
        const [x, y] = bytePair()
        serveSync(a.log, framedPort(y))
        await sync(b.log, framedPort(x))
        expect(await b.fs.readBytes('img.bin')).toEqual(new Uint8Array([0, 255, 1, 254]))
        expect(await state(b.log)).toEqual(await state(a.log))
    })

    it('replicate a write, and a change made outside the log, as they happen', async () => {
        const [ta, tb] = messageChannelTransport('alice', 'bob')
        expect(ta.address).toBe('memory:alice')
        const a = replica('alice', { 'a.md': 'A' })
        const b = replica('bob')
        await observeAll(a.log)
        const ra = replicate(a.log, ta)
        const rb = replicate(b.log, tb, { peers: [ta.address] })
        await waitFor(async () => (await b.fs.exists('a.md')) && (await b.fs.readFile('a.md')) === 'A')
        // A write through the log.
        await b.log.put('a.md', (await b.log.head('a.md'))!.id, 'A from bob')
        await waitFor(async () => (await a.fs.readFile('a.md')) === 'A from bob')
        // A change by something else: the watch hears it.
        await a.fs.writeFile('n.md', 'new, from vim')
        await waitFor(async () => (await b.fs.exists('n.md')) && (await b.fs.readFile('n.md')) === 'new, from vim')
        await ra.idle()
        await rb.idle()
        expect(await state(a.log)).toEqual(await state(b.log))
        ra.close()
        rb.close()
        ta.close()
        tb.close()
    })

    it('skip a peer that does not answer, and sync with one that does', async () => {
        const net = memoryNetwork()
        const a = replica('alice', { 'a.md': 'A' })
        await observeAll(a.log)
        const ta = net.transport('alice')
        const gone = net.transport('gone')
        gone.close()
        replicate(a.log, ta)
        const b = replica('bob')
        const errors: string[] = []
        const rb = replicate(b.log, net.transport('bob'), { peers: ['memory:gone', 'memory:alice'], onError: (e) => errors.push((e as { code?: string }).code ?? '') })
        await waitFor(async () => b.fs.exists('a.md'))
        await rb.idle()
        expect(errors).toEqual(['ECONNREFUSED'])
    })
})

// ── Numbers ──────────────────────────────────────────────────────────────────

describe('What a sync costs', () => {
    it('for a 200-file vault’s first sync, and for one file changed after', async () => {
        const a = replica('alice')
        for (let i = 0; i < 200; i++) await a.log.put(`notes/note-${i}.md`, null, `# Note ${i}\n\n${'Some prose. '.repeat(40)}\n`)
        const b = replica('bob')
        const measure = async () => {
            const { port1, port2 } = new MessageChannel()
            serveSync(a.log, port2)
            const { port, count } = counted(port1)
            await sync(b.log, port)
            return count
        }
        const first = await measure()
        expect(await files(b.fs)).toHaveLength(200)
        const head = (await a.log.head('notes/note-7.md'))!
        await a.log.put('notes/note-7.md', head.id, '# Note 7, changed\n')
        const one = await measure()
        const none = await measure()
        // The note's numbers: `PRINT_SYNC_COSTS=1 vitest run sync`.
        if (process.env.PRINT_SYNC_COSTS) {
            process.stdout.write(
                `sync costs: first sync of 200 files ${first.messages} messages, ${first.bytes} bytes; ` +
                    `one file changed ${one.messages} messages, ${one.bytes} bytes; nothing changed ${none.messages} messages, ${none.bytes} bytes\n`,
            )
        }
        expect(one.messages).toBeLessThan(20)
        expect(none.messages).toBeLessThanOrEqual(6)
    })
})

async function waitFor(check: () => Promise<boolean>, timeout = 3000): Promise<void> {
    const start = Date.now()
    while (!(await check())) {
        if (Date.now() - start > timeout) throw new Error('timed out waiting')
        await new Promise((resolve) => setTimeout(resolve, 5))
    }
}

// ── Peers that do not keep to the protocol ───────────────────────────────────

describe('A hostile peer', () => {
    /** `log`'s session pulling from a peer answering with `handlers`. */
    async function pullFrom(log: VersionLog, handlers: Record<string, (...args: any[]) => unknown>, paths?: string[]) {
        const { port1, port2 } = new MessageChannel()
        peer(port2, { 'sync.pull': () => ({ paths: [], applied: 0, refused: [], conflicts: [] }), ...handlers })
        const session = serveSync(log, port1, { paths })
        try {
            return await session.sync()
        } finally {
            session.close()
        }
    }

    it('cannot write outside the scope, into .vault, or with records nobody asked for', async () => {
        const honest = replica('alice', { 'notes/a.md': 'A', 'private/p.md': 'P' })
        await observeAll(honest.log)
        const a = (await honest.log.head('notes/a.md'))!
        const p = (await honest.log.head('private/p.md'))!
        const bytes = encoder.encode('A')
        const forged = { ...a, path: '.vault/objects/aa/bb', id: versionId({ ...a, path: '.vault/objects/aa/bb' }) }
        const victim = replica('bob')
        const report = await pullFrom(
            victim.log,
            {
                'sync.summary': (_scope: unknown, prefixes: string[]) => prefixes.map((prefix) => ({ prefix, digest: 'x', paths: { 'notes/a.md': 'lie' } })),
                'sync.ids': () => ({ 'notes/a.md': [a.id] }),
                // Asked for notes/a.md; answers with more paths and versions.
                'sync.records': () => ({
                    'notes/a.md': [a, p],
                    'private/p.md': [p],
                    '.vault/objects/aa/bb': [forged],
                    '.vault/share.json': [forged],
                }),
                'sync.objects': streaming(async function* () {
                    yield ['f'.repeat(64), 0, 1, encoder.encode('unrequested')]
                    yield [a.content, 0, 1, bytes]
                }),
            },
            ['notes/'],
        )
        expect(report.pulled.paths).toEqual(['notes/a.md'])
        expect(await files(victim.fs)).toEqual(['notes/a.md'])
        expect(await victim.fs.exists('.vault/objects/aa/bb')).toBe(false)
        expect(await victim.fs.exists('.vault/share.json')).toBe(false)
        expect(await victim.log.hasObject('f'.repeat(64))).toBe(false)
    })

    it('lying about digests costs round trips, not writes', async () => {
        const victim = replica('bob', { 'notes/a.md': 'A' })
        await observeAll(victim.log)
        const before = await state(victim.log)
        const report = await pullFrom(victim.log, {
            'sync.summary': (_scope: unknown, prefixes: string[]) => prefixes.map((prefix) => ({ prefix, digest: 'lie', paths: { 'notes/a.md': 'lie', 'b.md': 'lie' } })),
            'sync.ids': () => ({ 'notes/a.md': [], 'b.md': ['0'.repeat(64)] }),
            'sync.records': () => ({ 'b.md': [{ id: '0'.repeat(64), content: '1'.repeat(64), parents: [], path: 'b.md', time: 0, size: 1 }] }),
            'sync.objects': streaming(async function* () {}),
        })
        expect(report.pulled.refused.map((r) => r.reason)).toEqual(['its id does not match what it says'])
        expect(await state(victim.log)).toEqual(before)
    })

    it('cannot reach a file through an id: a forged id names nothing, and is not remembered', async () => {
        const victim = replica('bob', { 'notes/plan.md': 'mine' })
        await observeAll(victim.log)
        const before = await state(victim.log)
        const evil = '../../../notes/plan.md'
        const forged = { id: evil, content: 'c'.repeat(64), parents: [evil], path: 'notes/plan.md', time: 0, size: 1 }
        const report = await pullFrom(victim.log, {
            'sync.summary': (_scope: unknown, prefixes: string[]) => prefixes.map((prefix) => ({ prefix, digest: 'lie', paths: { 'notes/plan.md': 'lie' } })),
            'sync.ids': () => ({ 'notes/plan.md': [evil, '0'.repeat(64)] }),
            'sync.records': () => ({ 'notes/plan.md': [forged, { ...forged, id: '0'.repeat(64) }] }),
            'sync.objects': streaming(async function* () {}),
        })
        // The traversing id was never asked for; the well-formed lie is refused.
        expect(report.pulled.refused.map((r) => r.reason)).toEqual(['it is not a well-formed version'])
        expect(await victim.fs.readFile('notes/plan.md')).toBe('mine')
        expect(await state(victim.log)).toEqual(before)
        // And applied directly, past the protocol: refused, nothing written.
        const direct = await victim.log.apply('notes/plan.md', [forged])
        expect(direct.refused.map((r) => r.reason)).toEqual(['it is not a well-formed version'])
        expect(await victim.fs.readFile('notes/plan.md')).toBe('mine')
        expect(await victim.fs.exists('.vault/refused')).toBe(false)
    })

    it('cannot move a file into a hidden path', async () => {
        const a = replica('alice', { 'notes/plan.md': 'plan' })
        await observeAll(a.log)
        const b = replica('bob')
        await sync(b.log, portTo(a.log))
        const head = (await b.log.head('notes/plan.md'))!
        for (const movedTo of ['.vault/auth/zz.json', 'notes/../.vault/x', '.git/config']) {
            const tombstone = { path: 'notes/plan.md', content: '', size: 0, parents: [head.id], deleted: true as const, movedTo, time: 1 }
            const result = await b.log.apply('notes/plan.md', [{ ...tombstone, id: versionId(tombstone) }])
            expect(result.refused.map((r) => r.reason)).toEqual(['the log keeps no hidden path'])
        }
        const moved = { path: 'notes/plan.md', content: head.content, size: head.size, parents: [head.id], from: '.vault/share.json', time: 1 }
        expect((await b.log.apply('notes/plan.md', [{ ...moved, id: versionId(moved) }])).refused.map((r) => r.reason)).toEqual(['the log keeps no hidden path'])
        expect(await b.fs.readFile('notes/plan.md')).toBe('plan')
        expect(await b.fs.exists('.vault/auth')).toBe(false)
    })

    it('cannot send more bytes for an object than its versions say it has', async () => {
        const honest = replica('alice', { 'a.md': 'four' })
        await observeAll(honest.log)
        const a = (await honest.log.head('a.md'))!
        const victim = replica('bob')
        const report = await pullFrom(victim.log, {
            'sync.summary': (_scope: unknown, prefixes: string[]) => prefixes.map((prefix) => ({ prefix, digest: 'x', paths: { 'a.md': 'lie' } })),
            'sync.ids': () => ({ 'a.md': [a.id] }),
            'sync.records': () => ({ 'a.md': [a] }),
            'sync.objects': streaming(async function* () {
                // A count it does not need, then a chunk past its size.
                yield [a.content, 0, 1_000_000, encoder.encode('four')]
                yield [a.content, 0, 1, new Uint8Array(1024)]
            }),
        })
        expect(report.pulled.refused.map((r) => r.reason)).toEqual(['its bytes are missing'])
        expect(await victim.fs.exists('a.md')).toBe(false)
    })

    it('cannot get a hidden path written locally either', async () => {
        const { log } = replica('alice')
        await expect(log.put('.vault/share.json', null, '{}')).rejects.toThrow(/hidden/)
        await expect(log.put('.git/config', null, '')).rejects.toThrow(/hidden/)
        await expect(log.move('a.md', '.vault/a.md')).rejects.toThrow(/hidden/)
        expect((await log.apply('.vault/x', [])).refused).toEqual([])
    })
})

describe('Refusals and the log’s own rules', () => {
    it('changes nothing when admit refuses a move', async () => {
        const fs = memoryVfs({ 'a.md': 'A' })
        const log = new VersionLog(fs, { admit: (v) => (v.from || v.movedTo ? 'no moves' : null) })
        const a = (await log.head('a.md'))!
        let renamed = false
        await expect(log.move('a.md', 'b.md', { rename: async () => void (renamed = true) })).rejects.toThrow(/no moves/)
        expect(renamed).toBe(false)
        expect(await log.versions('a.md')).toEqual([a])
        expect(await fs.exists('.vault/versions/b.md')).toBe(false)
    })

    it('holds a version whose parent was refused in an earlier exchange, and takes both once the parent is admitted', async () => {
        const a = replica('alice', { 'a.md': 'A' })
        await observeAll(a.log)
        let allowAlice2 = false
        const b = replica('bob', {}, { admit: (v) => (v.author === 'alice' && v.parents.length && !allowAlice2 ? 'not yet' : null) })
        await sync(b.log, portTo(a.log))
        const v2 = await a.log.put('a.md', (await a.log.head('a.md'))!.id, 'A2')
        if (!v2.ok) throw new Error('expected a write')
        const first = await sync(b.log, portTo(a.log))
        expect(first.pulled.refused.map((r) => r.reason)).toEqual(['not yet'])
        // Its child comes alone in the next exchange (the parent is already
        // offered and refused): it is held back with it.
        const carol = replica('carol', {}, {})
        await sync(carol.log, portTo(a.log))
        const v3 = await carol.log.put('a.md', v2.version.id, 'A3')
        if (!v3.ok) throw new Error('expected a write')
        const { port1, port2 } = new MessageChannel()
        serveSync(carol.log, port2, { offer: (v) => v.id === v3.version.id })
        const second = await sync(b.log, port1)
        expect(second.pulled.refused.map((r) => r.reason)).toEqual(['it follows a refused version'])
        expect(await b.fs.readFile('a.md')).toBe('A')
        allowAlice2 = true
        await sync(b.log, portTo(a.log))
        await sync(b.log, portTo(carol.log))
        expect(await b.fs.readFile('a.md')).toBe('A3')
    })

    it('records a delete the watch saw only once the file has stayed gone', async () => {
        const [ta, tb] = messageChannelTransport('alice', 'bob')
        const a = replica('alice', { 'a.md': 'A', 'b.md': 'B' })
        const b = replica('bob')
        await observeAll(a.log)
        const ra = replicate(a.log, ta, { confirmDelete: 30 })
        const rb = replicate(b.log, tb, { peers: [ta.address] })
        await waitFor(async () => (await b.fs.exists('a.md')) && (await b.fs.exists('b.md')))
        // Saved by delete then rename: back within the window.
        await a.fs.unlink('a.md')
        await a.fs.writeFile('a.md', 'A, saved')
        // Gone for good.
        await a.fs.unlink('b.md')
        await waitFor(async () => !(await b.fs.exists('b.md')))
        await waitFor(async () => (await b.fs.readFile('a.md')) === 'A, saved')
        expect((await a.log.versions('a.md')).some((v) => v.deleted)).toBe(false)
        expect((await a.log.history('a.md')).length).toBe(2)
        for (const x of [ra, rb, ta, tb]) x.close()
    })

    it('refuses a configuration that cannot check what it requires', () => {
        expect(() => new VersionLog(memoryVfs(), { requireSignatures: true })).toThrow(/needs a verifier/)
    })

    it('settles a path a crash left between storing and settling, when the log next opens', async () => {
        const a = replica('alice', { 'a.md': 'A' })
        await observeAll(a.log)
        const b = replica('bob')
        await sync(b.log, portTo(a.log))
        const v2 = await a.log.put('a.md', (await a.log.head('a.md'))!.id, 'A2')
        if (!v2.ok) throw new Error('expected a write')
        // As a crash would leave it: the version stored, the journal written, nothing settled.
        await b.fs.writeFile(`.vault/versions/a.md/${v2.version.id}.json`, JSON.stringify(v2.version))
        await b.fs.mkdir(`.vault/objects/${v2.version.content.slice(0, 2)}`, { recursive: true })
        await b.fs.writeBytes(`.vault/objects/${v2.version.content.slice(0, 2)}/${v2.version.content}`, encoder.encode('A2'))
        await b.fs.mkdir('.vault/settling', { recursive: true })
        await b.fs.writeFile('.vault/settling/x', 'a.md')
        const reopened = new VersionLog(b.fs)
        expect((await reopened.head('a.md'))?.id).toBe(v2.version.id)
        expect(await b.fs.readFile('a.md')).toBe('A2')
        expect(await b.fs.exists('.vault/settling/x')).toBe(false)
    })
})

describe('Bytes on the wire', () => {
    it('sends a file larger than a frame in chunks', async () => {
        const big = new Uint8Array(MAX_FRAME + 123_457).map((_, i) => (i * 31) & 0xff)
        const a = replica('alice')
        await a.log.put('big.bin', null, big)
        const b = replica('bob')
        const [x, y] = bytePair(64 * 1024)
        serveSync(a.log, framedPort(y))
        await sync(b.log, framedPort(x))
        // By hash: a deep equality over four million bytes is the slow part.
        expect(hex(await b.fs.readBytes('big.bin'))).toBe(hex(big))
    })

    it('hangs up on a frame over the limit, without buffering it', async () => {
        const [x, y] = bytePair()
        const port = framedPort(x)
        let closed = false
        port.addEventListener('close', () => void (closed = true))
        port.addEventListener('message', () => {})
        const header = new Uint8Array(4)
        new DataView(header.buffer).setUint32(0, MAX_FRAME + 1)
        await y.write(header)
        await waitFor(async () => closed)
    })

    it('reads a map key `__proto__` as a key, not a prototype', () => {
        // { "__proto__": { "polluted": true } } as CBOR.
        const bytes = new Uint8Array([0xa1, 0x69, ...encoder.encode('__proto__'), 0xa1, 0x68, ...encoder.encode('polluted'), 0xf5])
        const value = decodeCbor(bytes) as Record<string, unknown>
        expect(Object.getPrototypeOf(value)).toBe(Object.prototype)
        expect(Object.keys(value)).toEqual(['__proto__'])
        expect(({} as Record<string, unknown>).polluted).toBeUndefined()
    })

    it('opens a connection on a channel, heard only by that channel', async () => {
        const net = memoryNetwork()
        const server = net.transport('server')
        const client = net.transport('client')
        const heard: string[] = []
        void (async () => {
            for await (const c of server.accept('share-1')) heard.push(`share-1 ${c.remote}`)
        })()
        void (async () => {
            for await (const c of server.accept('share-2')) heard.push(`share-2 ${c.remote}`)
        })()
        const one = await client.connect('memory:server', 'share-2')
        expect(one.channel).toBe('share-2')
        await waitFor(async () => heard.length === 1)
        expect(heard).toEqual(['share-2 client'])
        server.close()
        client.close()
    })
})
