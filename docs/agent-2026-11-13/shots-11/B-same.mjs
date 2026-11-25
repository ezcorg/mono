// SPDX-License-Identifier: AGPL-3.0-only
// Are two directories of shots the same pictures? Item B's proof that the
// `lines` design did not change: the shots of the tree before the tokens
// against the shots after, pixel by pixel.
//
//   node B-same.mjs <dir-a> <dir-b> [--match lines]
//
// Prints, per file that differs, how many pixels do and the box they are
// in; exits 1 when any does. A scene whose pixels move between two runs of
// one tree (a list still loading, a face arriving) shows up here too: run
// the scene again before reading a difference as a change.
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const store = path.join(repo, 'node_modules/.pnpm')
const pngjs = fs.readdirSync(store).find((name) => name.startsWith('pngjs@'))
if (!pngjs) throw new Error('pngjs is not installed (pnpm install at the root)')
const { PNG } = createRequire(import.meta.url)(path.join(store, pngjs, 'node_modules/pngjs'))

const [a, b] = process.argv.slice(2)
const match = process.argv.includes('--match') ? process.argv[process.argv.indexOf('--match') + 1] : ''
if (!a || !b) throw new Error('usage: node B-same.mjs <dir-a> <dir-b> [--match text]')

let compared = 0
let differing = 0
for (const name of fs.readdirSync(a).filter((n) => n.endsWith('.png') && n.includes(match)).sort()) {
    if (!fs.existsSync(path.join(b, name))) { console.log(`${name}: only in ${a}`); differing++; continue }
    compared++
    const bytesA = fs.readFileSync(path.join(a, name))
    const bytesB = fs.readFileSync(path.join(b, name))
    if (bytesA.equals(bytesB)) continue
    const one = PNG.sync.read(bytesA)
    const two = PNG.sync.read(bytesB)
    if (one.width !== two.width || one.height !== two.height) { console.log(`${name}: ${one.width}x${one.height} against ${two.width}x${two.height}`); differing++; continue }
    let count = 0, l = Infinity, t = Infinity, r = -1, bottom = -1, worst = 0
    for (let y = 0; y < one.height; y++) for (let x = 0; x < one.width; x++) {
        const i = (y * one.width + x) * 4
        const d = Math.max(Math.abs(one.data[i] - two.data[i]), Math.abs(one.data[i + 1] - two.data[i + 1]), Math.abs(one.data[i + 2] - two.data[i + 2]))
        if (!d) continue
        count++; worst = Math.max(worst, d)
        l = Math.min(l, x); t = Math.min(t, y); r = Math.max(r, x); bottom = Math.max(bottom, y)
    }
    if (!count) continue
    differing++
    console.log(`${name}: ${count} pixels differ (by up to ${worst} of 255), within x ${l}..${r}, y ${t}..${bottom}`)
}
console.log(`${compared} compared, ${differing} differ`)
process.exitCode = differing ? 1 : 0
