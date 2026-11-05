// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest'
import { memoryVfs } from '../memory.js'
import { isHidden, normalizePath } from '../path.js'
import { walk } from '../vfs.js'
import { VersionLog, settleVersions, type FileVersion } from '../versions.js'
import { serveSync, sync } from './protocol.js'

interface Replica {
    name: string
    fs: ReturnType<typeof memoryVfs>
    log: VersionLog
}

function replica(name: string, files: Record<string, string> = {}): Replica {
    const fs = memoryVfs(files)
    return { name, fs, log: new VersionLog(fs, { signer: { id: name, sign: async () => new Uint8Array([1]) } }) }
}

async function exchange(a: Replica, b: Replica): Promise<number> {
    const { port1, port2 } = new MessageChannel()
    serveSync(b.log, port2)
    const report = await sync(a.log, port1)
    return report.pulled.applied + report.pushed.applied
}

async function files(r: Replica): Promise<string[]> {
    const out: string[] = []
    for await (const rooted of walk(r.fs, '/')) {
        const path = normalizePath(rooted)
        if (!isHidden(path)) out.push(path)
    }
    return out.sort()
}

/** Files with their text and head, and every logged path's head. */
async function state(r: Replica) {
    const out: Record<string, unknown> = {}
    for (const path of await files(r)) out[path] = { text: await r.fs.readFile(path), head: (await r.log.head(path))?.id }
    for (const path of await r.log.paths()) out[`log:${path}`] = settleVersions(await r.log.versions(path)).leaf?.id ?? null
    return out
}

/** Sync every pair until a round applies nothing. */
async function settleAll(replicas: Replica[]): Promise<void> {
    for (let round = 0; round < 10; round++) {
        let applied = 0
        for (const a of replicas) for (const b of replicas) if (a !== b) applied += await exchange(a, b)
        if (!applied) return
    }
    throw new Error('no fixed point after ten rounds')
}

/** A small seeded generator, so a failing trial can be replayed. */
function random(seed: number) {
    return () => {
        seed = (seed + 0x6d2b79f5) | 0
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
}

describe('The tie-break', () => {
    it('is a function of the versions, not of the order they came in (the Alice, Bob, Carol case)', async () => {
        // Two writes on one base whose ids put Bob's first.
        let n = 0
        let alice: Replica, bob: Replica, carol: Replica, a1: FileVersion, b1: FileVersion
        for (;;) {
            alice = replica('alice', { 'plan.md': 'p' })
            await alice.log.head('plan.md')
            bob = replica('bob')
            carol = replica('carol')
            await exchange(bob, alice)
            await exchange(carol, alice)
            const p = (await alice.log.head('plan.md'))!.id
            const ra = await alice.log.put('plan.md', p, `alice ${n}`)
            const rb = await bob.log.put('plan.md', p, `bob ${n}`)
            if (!ra.ok || !rb.ok) throw new Error('expected writes')
            a1 = ra.version
            b1 = rb.version
            if (b1.id < a1.id) break
            n++
        }
        // Alice hears of b1 through Carol: b1 wins, a1 is the copy.
        await exchange(carol, bob)
        await exchange(alice, carol)
        expect(await alice.fs.readFile('plan.md')).toBe(`bob ${n}`)
        // Alice saves on what she sees.
        const a2 = await alice.log.put('plan.md', b1.id, 'alice, on bob')
        expect(a2.ok).toBe(true)
        // Bob receives a1 and a2 in one batch.
        await exchange(bob, alice)
        await settleAll([alice, bob, carol])
        expect(await bob.fs.readFile('plan.md')).toBe('alice, on bob')
        expect(await state(bob)).toEqual(await state(alice))
        expect(await state(carol)).toEqual(await state(alice))
        expect((await files(alice)).filter((p) => p !== 'plan.md')).toHaveLength(1)
    })

    it('converges whatever the order of writes and exchanges between four replicas (40 seeded trials)', async () => {
        // Replay one trial with its trace: `TRIAL=12 vitest run settle`;
        // run more with `TRIALS=400`.
        const only = process.env.TRIAL ? Number(process.env.TRIAL) : null
        const trials = Number(process.env.TRIALS ?? 40)
        for (let trial = 0; trial < trials; trial++) {
            if (only !== null && trial !== only) continue
            const trace: string[] = []
            const next = random(trial + 1)
            const pick = <T,>(list: T[]) => list[Math.floor(next() * list.length)]
            const replicas = ['r0', 'r1', 'r2', 'r3'].map((name) => replica(name))
            await replicas[0].log.put('a.md', null, 'a')
            await replicas[0].log.put('b.md', null, 'b')
            await settleAll(replicas)
            for (let step = 0; step < 24; step++) {
                const r = pick(replicas)
                const roll = next()
                if (roll < 0.35) {
                    // Exchange with another, in either direction.
                    const other = pick(replicas.filter((x) => x !== r))
                    trace.push(`${step} ${r.name} <-> ${other.name}: ${await exchange(r, other)}`)
                    continue
                }
                const present = await files(r)
                const path = pick(['a.md', 'b.md', 'c.md'])
                const head = await r.log.head(path)
                if (roll < 0.75 || !present.length) {
                    const res = await r.log.put(path, head?.id ?? null, `${r.name} ${step}`)
                    trace.push(`${step} ${r.name} put ${path} on ${head?.id.slice(0, 6)} -> ${res.ok ? res.version.id.slice(0, 6) : 'conflict'}`)
                } else if (roll < 0.88 && head) {
                    await r.fs.unlink(path)
                    await r.log.remove(path)
                    trace.push(`${step} ${r.name} remove ${path}`)
                } else if (head) {
                    const to = pick(['moved/a.md', 'c.md', 'd.md'].filter((p) => p !== path))
                    if (await r.fs.exists(to)) continue
                    trace.push(`${step} ${r.name} move ${path} -> ${to}`)
                    await r.log.move(path, to, {
                        rename: async () => {
                            await r.fs.mkdir('moved', { recursive: true })
                            await r.fs.rename(path, to)
                        },
                    })
                }
            }
            await settleAll(replicas)
            if (only !== null) {
                console.log(trace.join('\n'))
                for (const r of replicas) {
                    const vs = await r.log.versions('a.md')
                    console.log(r.name, 'HEAD', (await r.fs.readFile('.vault/versions/a.md/HEAD').catch(() => '-')).slice(0, 6), vs.map((v) => `${v.id.slice(0, 6)}<${v.parents.map((p) => p.slice(0, 6)).join(',')}${v.deleted ? ' X' : ''}${v.from ? ' from ' + v.from : ''}${v.movedTo ? ' to ' + v.movedTo : ''}${v.derived ? ' d' : ''}`).join(' '), await files(r))
                }
            }
            const first = await state(replicas[0])
            for (const r of replicas.slice(1)) expect(await state(r), `trial ${trial}, ${r.name}`).toEqual(first)
        }
    }, 60_000)

    it('settles a delete, an edit and a move of one file made at once: the edit stays, the move arrives', async () => {
        const orders = [
            [0, 1, 2],
            [2, 1, 0],
            [1, 2, 0],
        ]
        const results: unknown[] = []
        for (const order of orders) {
            const rs = ['deleter', 'editor', 'mover'].map((name) => replica(name))
            await rs[0].log.put('notes/a.md', null, 'base')
            await settleAll(rs)
            const base = (await rs[1].log.head('notes/a.md'))!
            await rs[0].fs.unlink('notes/a.md')
            await rs[0].log.remove('notes/a.md')
            await rs[1].log.put('notes/a.md', base.id, 'edited')
            await rs[2].log.move('notes/a.md', 'archive/a.md', {
                rename: async () => {
                    await rs[2].fs.mkdir('archive', { recursive: true })
                    await rs[2].fs.rename('notes/a.md', 'archive/a.md')
                },
            })
            // Exchanges in this trial's order, then everyone with everyone.
            await exchange(rs[order[0]], rs[order[1]])
            await exchange(rs[order[1]], rs[order[2]])
            await settleAll(rs)
            const s = await state(rs[0])
            expect(await state(rs[1])).toEqual(s)
            expect(await state(rs[2])).toEqual(s)
            expect(await files(rs[0])).toEqual(['archive/a.md', 'notes/a.md'])
            expect(await rs[0].fs.readFile('notes/a.md')).toBe('edited')
            expect(await rs[0].fs.readFile('archive/a.md')).toBe('base')
            results.push(s)
        }
        // And the same end whatever the order.
        expect(results[1]).toEqual(results[0])
        expect(results[2]).toEqual(results[0])
    })

    it('names a conflict copy the same on replicas in different time zones', async () => {
        const original = process.env.TZ
        try {
            const a = replica('alice', { 'plan.md': 'p' })
            await a.log.head('plan.md')
            const b = replica('bob')
            await exchange(b, a)
            const p = (await a.log.head('plan.md'))!.id
            await a.log.put('plan.md', p, 'from alice')
            await b.log.put('plan.md', p, 'from bob')
            process.env.TZ = 'America/Los_Angeles'
            await exchange(a, b)
            const there = (await files(a)).filter((f) => f !== 'plan.md')
            process.env.TZ = 'Asia/Tokyo'
            const c = replica('carol')
            await exchange(c, b)
            expect((await files(c)).filter((f) => f !== 'plan.md')).toEqual(there)
            expect((await files(b)).filter((f) => f !== 'plan.md')).toEqual(there)
            expect(there[0]).toMatch(/^plan \(conflict [0-9a-f]{6}\)\.md$/)
        } finally {
            process.env.TZ = original
        }
    })
})
