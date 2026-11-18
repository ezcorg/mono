// SPDX-License-Identifier: AGPL-3.0-only
// Open each prototype from the hand-off's file URL, light, ?dark and
// ?empty, and list any request that failed (a sheet, a face): none should.
//
//   node check-handoff.mjs [/work/handoff/designs-9]
import fs from 'node:fs'
import path from 'node:path'
import { chromium } from './lib.mjs'

const root = path.resolve(process.argv[2] ?? '/work/handoff/designs-9')
const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_BIN ?? '/work/bin/pw-chromium', headless: true })
let bad = 0
const names = fs.readdirSync(path.join(root, 'prototypes')).filter((f) => f.endsWith('.html')).map((f) => f.slice(0, -5))
for (const name of names) {
    for (const q of ['', '?dark', '?empty', ...(name === 'links' ? ['?many'] : [])]) {
        const page = await browser.newPage()
        const failed = []
        page.on('requestfailed', (r) => failed.push(r.url()))
        page.on('response', (r) => { if (r.status() >= 400) failed.push(`${r.status()} ${r.url()}`) })
        await page.goto(`file://${root}/prototypes/${name}.html${q}`)
        await page.evaluate(() => document.fonts.ready)
        const faces = await page.evaluate(() => [...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family))
        console.log(`${name}${q}: ${failed.length ? 'FAILED ' + failed.join(', ') : 'no failed request'}; faces loaded: ${[...new Set(faces)].join(', ') || 'none yet'}`)
        bad += failed.length
        await page.close()
    }
}
await browser.close()
process.exit(bad ? 1 : 0)
