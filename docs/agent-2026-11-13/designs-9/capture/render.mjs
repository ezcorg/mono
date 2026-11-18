// SPDX-License-Identifier: AGPL-3.0-only
// Render the mock-ups (../mockups/*.html, made by make.mjs) to PNG in the
// current shots' conditions: 1440×900 and 700×900, light and dark (the
// theme by `data-theme` on the root, as the app sets it). Output beside the
// current shots: shots/mock-<name>-<theme>-<wide|narrow>.png.
//
//   node ../mockups/make.mjs && node build-tokens.mjs && node render.mjs [name …]
import fs from 'node:fs'
import path from 'node:path'
import { chromium, designs, OUT, WIDE, NARROW } from './lib.mjs'

const dir = path.join(designs, 'mockups')
const wanted = process.argv.slice(2)
const names = fs.readdirSync(dir).filter((f) => f.endsWith('.html')).map((f) => f.slice(0, -5)).filter((n) => !wanted.length || wanted.includes(n))
const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_BIN ?? '/work/bin/pw-chromium', headless: true })
try {
    for (const name of names) {
        for (const [tag, size] of [['wide', WIDE], ['narrow', NARROW]]) {
            const page = await browser.newPage({ viewport: size, deviceScaleFactor: 1 })
            await page.goto(`file://${path.join(dir, name + '.html')}`)
            for (const theme of ['light', 'dark']) {
                await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
                await page.evaluate(() => document.fonts.ready)
                await page.waitForTimeout(100)
                await page.screenshot({ path: path.join(OUT, `mock-${name}-${theme}-${tag}.png`) })
            }
            await page.close()
        }
        console.log('rendered', name)
    }
} finally {
    await browser.close()
}
