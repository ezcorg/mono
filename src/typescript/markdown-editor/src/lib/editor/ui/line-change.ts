// SPDX-License-Identifier: AGPL-3.0-only
// ==============================================================================
// A file's change as whole lines
// ==============================================================================
//
// When a file shown as code changes under the view (a setting written into
// the settings file open there), the change is laid under the person's
// unsaved edits. Cut as one span from the common prefix and suffix of
// characters, it could begin or end inside a line, and land in the middle
// of the line being typed (Firefox, a disk profile: `# round 1 d6xp` split
// in two as the write landed, and the file no longer parsed). Here it is
// cut on line boundaries: the lines that differ, replaced whole, inserted
// whole or removed whole; a difference in the trailing newlines alone is
// no change (a writer that ends the file with one, another that does not).

export interface LineChange {
    from: number
    to: number
    insert: string
}

/** The change from `base` to `text` as whole lines, in `base`'s offsets,
 *  or null when they differ in their trailing newlines alone. */
export function lineChange(base: string, text: string): LineChange | null {
    const body = (s: string) => s.replace(/\n+$/, '')
    const b = body(base)
    const t = body(text)
    if (b === t) return null
    const bl = b.split('\n')
    const tl = t.split('\n')
    let pre = 0
    while (pre < bl.length && pre < tl.length && bl[pre] === tl[pre]) pre++
    let suf = 0
    while (suf < bl.length - pre && suf < tl.length - pre && bl[bl.length - 1 - suf] === tl[tl.length - 1 - suf]) suf++
    // Where line `i` of the base starts (its offset).
    const start = (i: number) => bl.slice(0, i).reduce((n, line) => n + line.length + 1, 0)
    const gone = bl.slice(pre, bl.length - suf)
    const come = tl.slice(pre, tl.length - suf)
    if (!gone.length) {
        // Lines inserted: before line `pre`, or after the last line.
        if (pre < bl.length) return { from: start(pre), to: start(pre), insert: come.join('\n') + '\n' }
        return { from: b.length, to: b.length, insert: '\n' + come.join('\n') }
    }
    const from = start(pre)
    const to = from + gone.join('\n').length
    if (!come.length) {
        // Lines removed, with one of the newlines around them.
        if (bl.length - suf < bl.length) return { from, to: to + 1, insert: '' }
        return { from: Math.max(0, from - 1), to, insert: '' }
    }
    return { from, to, insert: come.join('\n') }
}

/**
 * The change from `base` to `text` as hunks of whole lines (each the lines
 * that differ between two that do not), in `base`'s offsets, in order; a
 * difference in the trailing newlines alone is none. A writer that redoes
 * a whole file (YAML's re-indenting a comment far from the key it set)
 * gives several hunks: each can be taken or left on its own.
 */
export function lineHunks(base: string, text: string): LineChange[] {
    const body = (s: string) => s.replace(/\n+$/, '')
    const b = body(base)
    const t = body(text)
    if (b === t) return []
    const bl = b.split('\n')
    const tl = t.split('\n')
    // The longest common run of lines, by the usual table (a settings
    // file is short).
    const n = bl.length
    const m = tl.length
    const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0))
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) lcs[i][j] = bl[i] === tl[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1])
    const starts: number[] = []
    for (let i = 0, at = 0; i <= n; i++) {
        starts.push(at)
        if (i < n) at += bl[i].length + 1
    }
    const hunks: LineChange[] = []
    const emit = (i0: number, i1: number, j0: number, j1: number) => {
        if (i0 === i1 && j0 === j1) return
        const come = tl.slice(j0, j1)
        if (i0 === i1) {
            // Lines inserted: before line `i0`, or after the last line.
            if (i0 < n) hunks.push({ from: starts[i0], to: starts[i0], insert: come.join('\n') + '\n' })
            else hunks.push({ from: b.length, to: b.length, insert: '\n' + come.join('\n') })
            return
        }
        const from = starts[i0]
        const to = from + bl.slice(i0, i1).join('\n').length
        if (!come.length) {
            // Lines removed, with one of the newlines around them.
            if (i1 < n) hunks.push({ from, to: to + 1, insert: '' })
            else hunks.push({ from: Math.max(0, from - 1), to, insert: '' })
            return
        }
        hunks.push({ from, to, insert: come.join('\n') })
    }
    let i = 0
    let j = 0
    let i0 = 0
    let j0 = 0
    while (i < n && j < m) {
        if (bl[i] === tl[j]) {
            emit(i0, i, j0, j)
            i++
            j++
            i0 = i
            j0 = j
        } else if (lcs[i + 1][j] >= lcs[i][j + 1]) i++
        else j++
    }
    emit(i0, n, j0, m)
    return hunks
}
