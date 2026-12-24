// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest'
import { memoryVfs } from './memory.js'
import { isHidden, normalizePath } from './path.js'
import { walk } from './vfs.js'
import { VersionLog, type VersionLogOptions } from './versions.js'
import { mergeDoodle, mergeNoteDoodles } from './merge.js'
import { serveSync, sync } from './sync/protocol.js'

// Two replicas' doodles, drawn apart and synced later: the union of the
// strokes, no conflict copy (merge.ts).

const SHEET = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 480" width="960" height="480" data-doodle="1">'
const STYLE = '<style>@media (prefers-color-scheme: dark) { [data-ink="ink"] { stroke: #e6e6e6 } }</style>'
const stroke = (author: string, t: number) => `<path data-author="${author}" data-t="${t}" data-ink="ink" stroke="#1e1e1e" stroke-width="6" fill="none" d="M1 1L${t % 900} 2"/>`
const tip = (id: string) => `<defs><path id="${id}" d="M-1 -1L1 -1 1 1-1 1Z"/></defs>`
const doodle = (...lines: string[]) => [SHEET, STYLE, ...lines, '</svg>', ''].join('\n')

const PATH = 'attachments/doodle-abc123.svg'

function replica(name: string, options: VersionLogOptions = {}) {
    const fs = memoryVfs({})
    return { name, fs, log: new VersionLog(fs, { signer: { id: name, sign: async () => new Uint8Array([1]) }, ...options }) }
}
type Replica = ReturnType<typeof replica>

async function exchange(a: Replica, b: Replica) {
    const { port1, port2 } = new MessageChannel()
    serveSync(b.log, port2)
    return sync(a.log, port1)
}

async function files(r: Replica): Promise<string[]> {
    const out: string[] = []
    for await (const rooted of walk(r.fs, '/')) {
        const path = normalizePath(rooted)
        if (!isHidden(path)) out.push(path)
    }
    return out.sort()
}

async function write(r: Replica, text: string) {
    const head = await r.log.head(PATH)
    const result = await r.log.put(PATH, head?.id ?? null, text)
    expect(result.ok).toBe(true)
}

/** Sync both ways until nothing more is applied. */
async function settleBoth(a: Replica, b: Replica) {
    for (let round = 0; round < 6; round++) {
        const one = await exchange(a, b)
        const two = await exchange(b, a)
        if (!one.pulled.applied && !one.pushed.applied && !two.pulled.applied && !two.pushed.applied) return
    }
    throw new Error('no fixed point')
}

describe('mergeDoodle', () => {
    const bytes = (text: string) => new TextEncoder().encode(text)
    const text = (out: Uint8Array | null) => (out ? new TextDecoder().decode(out) : null)

    it('takes the union of strokes, ordered by time then author, less what one side took away from the fork', () => {
        const base = doodle(stroke('ann', 10), stroke('bob', 20))
        const ours = doodle(stroke('ann', 10), stroke('bob', 20), stroke('ann', 40))
        // Bob took his stroke back and drew two more.
        const theirs = doodle(stroke('ann', 10), stroke('bob', 30), stroke('bob', 50))
        expect(text(mergeDoodle(PATH, { base: bytes(base), ours: bytes(ours), theirs: bytes(theirs) }))).toBe(
            doodle(stroke('ann', 10), stroke('bob', 30), stroke('ann', 40), stroke('bob', 50)),
        )
    })

    it('is the same whichever side is ours, given the same sheet', () => {
        const base = doodle(stroke('ann', 10))
        const a = bytes(doodle(stroke('ann', 10), stroke('ann', 12), tip('tip-box')))
        const b = bytes(doodle(stroke('bob', 11)))
        expect(text(mergeDoodle(PATH, { base: bytes(base), ours: a, theirs: b }))).toBe(text(mergeDoodle(PATH, { base: bytes(base), ours: b, theirs: a })))
    })

    it('keeps the tips both sides declared, before the strokes', () => {
        const out = text(mergeDoodle(PATH, { base: null, ours: bytes(doodle(tip('tip-box'), stroke('ann', 1))), theirs: bytes(doodle(tip('tip-ab12cd'), tip('tip-box'), stroke('bob', 2))) }))
        expect(out).toBe(doodle(tip('tip-ab12cd'), tip('tip-box'), stroke('ann', 1), stroke('bob', 2)))
    })

    it('writes the clean doodle only: no script, no on* attribute, no other markup from either side', () => {
        const hostile = [
            '<defs><path id="tip-box" d="M-1 -1L1 -1 1 1-1 1Z" onload="x()"/></defs>',
            '<script>window.__pwned = 1</script>',
            '<image href="x" onerror="x()"/>',
            '<path data-author="eve" data-t="9" stroke="url(javascript:x())" d="M1 1L2 2"/>',
            '<path data-author="eve" data-t="8" d="M1 1L2 2" onmouseover="x()"/>',
            '<style>@import url(https://evil.example/x.css)</style>',
        ]
        const ours = doodle(stroke('ann', 1), ...hostile)
        const theirs = doodle(stroke('bob', 2), '<foreignObject><img src="x" onerror="x()"/></foreignObject>')
        const merged = text(mergeDoodle(PATH, { base: null, ours: bytes(ours), theirs: bytes(theirs) }))!
        expect(merged).toBe(doodle(stroke('ann', 1), stroke('bob', 2)))
        expect(merged).not.toMatch(/script|onload|onerror|onmouseover|javascript|foreignObject|<image|@import/)
        // A root with an attribute of its own is not merged at all.
        expect(mergeDoodle(PATH, { base: null, ours: bytes(ours.replace('data-doodle="1"', 'data-doodle="1" onload="x()"')), theirs: bytes(theirs) })).toBeNull()
    })

    it('takes no file that is not a doodle on both sides', () => {
        expect(mergeDoodle('a.md', { base: null, ours: bytes(doodle()), theirs: bytes(doodle()) })).toBeNull()
        expect(mergeDoodle(PATH, { base: null, ours: bytes(doodle()), theirs: bytes('<svg viewBox="0 0 1 1"></svg>') })).toBeNull()
    })
})

describe('mergeNoteDoodles', () => {
    const bytes = (text: string) => new TextEncoder().encode(text)
    const note = (body: string, after = 'After.') => `# Plan\n\n\`\`\`doodle ${PATH}\n${body}\`\`\`\n\n${after}\n`
    const out = (base: string | null, ours: string, theirs: string) => {
        const merged = mergeNoteDoodles('plan.md', { base: base === null ? null : bytes(base), ours: bytes(ours), theirs: bytes(theirs) })
        return merged ? new TextDecoder().decode(merged) : null
    }
    const base = note(doodle(stroke('ann', 1)))

    it('merges a note whose doodle alone was drawn on apart', () => {
        expect(out(base, note(doodle(stroke('ann', 1), stroke('ann', 4))), note(doodle(stroke('ann', 1), stroke('bob', 2))))).toBe(note(doodle(stroke('ann', 1), stroke('bob', 2), stroke('ann', 4))))
    })

    it('takes the rest of the note from the one side that changed it', () => {
        expect(out(base, note(doodle(stroke('ann', 1), stroke('ann', 4)), 'Changed.'), note(doodle(stroke('ann', 1), stroke('bob', 2))))).toBe(note(doodle(stroke('ann', 1), stroke('bob', 2), stroke('ann', 4)), 'Changed.'))
    })

    it('reads a fence closed by a longer or an indented fence as CommonMark does: the prose after it is no part of the drawing', () => {
        // The critic's case: a lazy match ran on to the next ``` fence, and
        // the prose between was merged and sorted into the SVG.
        for (const closer of ['````', '   ```']) {
            const prose = 'Between the fences.\n\n```js\nlet x = 1\n```\n'
            const fenced = (body: string, words: string) => `# Plan\n\n\`\`\`doodle ${PATH}\n${body}${closer}\n\n${words}\n\n${prose}`
            const merged = out(fenced(doodle(stroke('ann', 1)), 'One.'), fenced(doodle(stroke('ann', 1), stroke('ann', 4)), 'One.'), fenced(doodle(stroke('ann', 1), stroke('bob', 2)), 'One.'))
            expect(merged, closer).toBe(fenced(doodle(stroke('ann', 1), stroke('bob', 2), stroke('ann', 4)), 'One.'))
            // The prose changed on both sides: a person's to reconcile.
            expect(out(fenced(doodle(stroke('ann', 1)), 'One.'), fenced(doodle(stroke('ann', 1)), 'Two.'), fenced(doodle(stroke('ann', 1)), 'Three.')), closer).toBeNull()
        }
    })

    it('makes no merge of a fence it is not sure of: never closed, closed by the other character or a shorter run, a body not ending in </svg>', () => {
        const open = (body: string, close: string) => `# Plan\n\n\`\`\`\`doodle ${PATH}\n${body}${close}After.\n`
        const sides = (close: string, body = (s: string) => s) => out(open(body(doodle(stroke('ann', 1))), close), open(body(doodle(stroke('ann', 1), stroke('ann', 4))), close), open(body(doodle(stroke('ann', 1), stroke('bob', 2))), close))
        expect(sides('')).toBeNull()
        expect(sides('~~~~\n')).toBeNull()
        expect(sides('```\n')).toBeNull()
        expect(sides('````\n', (s) => s + 'Words a person wrote.\n')).toBeNull()
        expect(sides('````\n')).not.toBeNull()
    })

    it('keeps a fence in a list item indented as the item: its body stays in the list', () => {
        // The final pass's `final-m5-doodle-2-n-made-live-peer-first`: the
        // merged body came out at column 0, the editor read the note again
        // with the fence's body out of the list, rebuilt the list, and the
        // stroke being drawn in its doodle was dropped.
        // As the editor writes it: every body line indented (an empty one
        // too), the doodle's own last newline an empty line before the fence.
        const indent = (body: string, by = '   ') => body.replace(/^(?=[^\n])/gm, by)
        // Deeper than a top-level fence may stand: a list in a list.
        const nested = (body: string) => `- One.\n  - Two.\n\n    \`\`\`doodle ${PATH}\n${indent(body, '    ')}    \n    \`\`\`\n\nAfter.\n`
        expect(out(nested(doodle(stroke('ann', 1))), nested(doodle(stroke('ann', 1), stroke('ann', 4))), nested(doodle(stroke('ann', 1), stroke('bob', 2))))).toBe(nested(doodle(stroke('ann', 1), stroke('bob', 2), stroke('ann', 4))))
        const listed = (body: string) => `# Plan\n\n1. First.\n2.  \n\n   \`\`\`doodle ${PATH}\n${indent(body)}   \n   \`\`\`\n\nAfter.\n`
        const merged = out(listed(doodle(stroke('ann', 1))), listed(doodle(stroke('ann', 1), stroke('ann', 4))), listed(doodle(stroke('ann', 1), stroke('bob', 2))))
        expect(merged).toBe(listed(doodle(stroke('ann', 1), stroke('bob', 2), stroke('ann', 4))))
        // A body line short of the fence's indentation: not sure, the copy.
        const short = (body: string) => listed(body).replace('   <svg', '<svg')
        expect(out(short(doodle(stroke('ann', 1))), short(doodle(stroke('ann', 1), stroke('ann', 4))), short(doodle(stroke('ann', 1), stroke('bob', 2))))).toBeNull()
    })

    it('keeps the copy when both changed the rest, or the doodles do not match up', () => {
        expect(out(base, note(doodle(stroke('ann', 1)), 'One.'), note(doodle(stroke('ann', 1)), 'Two.'))).toBeNull()
        expect(out(base, note(doodle()), '# Plan\n\nNo doodle.\n')).toBeNull()
        expect(out(null, '# A\n', '# B\n')).toBeNull()
    })
})

describe('a doodle drawn on two replicas apart', () => {
    it('merges to the union of strokes on both, the same version, with no conflict copy', async () => {
        const a = replica('alice')
        const b = replica('bob')
        await write(a, doodle(stroke('alice', 10)))
        await settleBoth(a, b)
        // Apart: Alice takes her stroke back and draws another; Bob draws two.
        await write(a, doodle(stroke('alice', 30)))
        await write(b, doodle(stroke('alice', 10), stroke('bob', 20), stroke('bob', 40)))
        await settleBoth(a, b)
        const want = doodle(stroke('bob', 20), stroke('alice', 30), stroke('bob', 40))
        for (const r of [a, b]) {
            expect(await files(r), r.name).toEqual([PATH])
            expect(await r.fs.readFile(PATH), r.name).toBe(want)
        }
        expect((await a.log.head(PATH))?.id).toBe((await b.log.head(PATH))?.id)
        const head = (await a.log.head(PATH))!
        expect(head.parents).toHaveLength(2)
    })

    it('merges a doodle made on both sides apart (no fork version) by the union', async () => {
        const a = replica('alice')
        const b = replica('bob')
        await write(a, doodle(stroke('alice', 1)))
        await write(b, doodle(stroke('bob', 2)))
        await settleBoth(a, b)
        for (const r of [a, b]) {
            expect(await files(r)).toEqual([PATH])
            expect(await r.fs.readFile(PATH)).toBe(doodle(stroke('alice', 1), stroke('bob', 2)))
        }
    })

    it('still keeps a conflict copy with the merge turned off', async () => {
        const a = replica('alice', { merge: null })
        const b = replica('bob', { merge: null })
        await write(a, doodle())
        await settleBoth(a, b)
        await write(a, doodle(stroke('alice', 1)))
        await write(b, doodle(stroke('bob', 2)))
        await settleBoth(a, b)
        expect(await files(a)).toHaveLength(2)
    })

    it('merges a stale write into the head instead of a copy', async () => {
        const a = replica('alice')
        await write(a, doodle(stroke('alice', 1)))
        const stale = (await a.log.head(PATH))!.id
        await write(a, doodle(stroke('alice', 1), stroke('bob', 2)))
        const result = await a.log.put(PATH, stale, doodle(stroke('alice', 1), stroke('alice', 3)))
        expect(result.ok).toBe(true)
        expect(await files(a)).toEqual([PATH])
        expect(await a.fs.readFile(PATH)).toBe(doodle(stroke('alice', 1), stroke('bob', 2), stroke('alice', 3)))
    })
})
