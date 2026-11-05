// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest'
import { lineChange, lineHunks } from './line-change'

/** `base` with `change` applied. */
const apply = (base: string, text: string) => {
    const c = lineChange(base, text)
    return c ? base.slice(0, c.from) + c.insert + base.slice(c.to) : base
}

describe('lineChange', () => {
    it('replaces, inserts and removes whole lines, and gives the text back', () => {
        const cases: [string, string][] = [
            ['files:\n  autosave: true\n# a\n', 'files:\n  autosave: false\n# a\n'],
            ['# a\n', 'files:\n  autosave: false\n# a\n'],
            ['# a\n# b', '# a\nfiles: { autosave: false }\n# b'],
            ['# a\nfiles: {}\n# b\n', '# a\n# b\n'],
            ['# a\n# b', '# a\n# b\nx: 1'],
            ['x: 1\n# a', '# a'],
            ['{}\n', 'files:\n  autosave: true\n'],
        ]
        for (const [base, text] of cases) {
            expect(apply(base, text).replace(/\n+$/, '')).toBe(text.replace(/\n+$/, ''))
            const c = lineChange(base, text)!
            // On line boundaries in the base.
            expect(c.from === 0 || base[c.from - 1] === '\n' || c.from === base.replace(/\n+$/, '').length).toBe(true)
        }
    })

    it('is no change when only the trailing newlines differ', () => {
        expect(lineChange('# a\n# b', '# a\n# b\n')).toBeNull()
        expect(lineChange('# a\n\n', '# a')).toBeNull()
    })
})

describe('lineHunks', () => {
    const applyAll = (base: string, text: string) => {
        let out = base
        for (const h of [...lineHunks(base, text)].reverse()) out = out.slice(0, h.from) + h.insert + out.slice(h.to)
        return out
    }
    it('gives the text back, hunk by hunk, each on line boundaries', () => {
        const cases: [string, string][] = [
            ['files:\n  autosave: true\n  # a\n# end typed', 'files:\n  autosave: false\n# a\n# end typed\n'],
            ['# one\n{}\n# two\n# three', '# one\nfiles:\n  autosave: true\n# two\n# three'],
            ['a\nb\nc\nd', 'a\nB\nc\nD\ne'],
            ['a\nb', 'b'],
            ['', 'x: 1'],
        ]
        for (const [base, text] of cases) expect(applyAll(base, text).replace(/\n+$/, '')).toBe(text.replace(/\n+$/, ''))
    })
    it('keeps changes far apart in hunks of their own', () => {
        const hunks = lineHunks('a\nb\nc\nd\ne', 'a\nB\nc\nd\nE')
        expect(hunks.length).toBe(2)
        expect(hunks.map((h) => h.insert)).toEqual(['B', 'E'])
    })
})
