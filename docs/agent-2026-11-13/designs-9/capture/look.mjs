// SPDX-License-Identifier: AGPL-3.0-only
// A look at the built page, as a reader opens it from a file URL: one
// screenshot per anchor named, for checking the page itself.
//
//   node look.mjs <index.html> <out-prefix> [anchor …]
import path from 'node:path'
import { chromium } from './lib.mjs'

const [file, prefix, ...anchors] = process.argv.slice(2)
const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_BIN ?? '/work/bin/pw-chromium', headless: true })
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
for (const anchor of anchors.length ? anchors : ['top']) {
    await page.goto(`file://${path.resolve(file)}${anchor === 'top' ? '' : '#' + anchor}`)
    await page.waitForTimeout(300)
    await page.screenshot({ path: `${prefix}-${anchor}.png` })
}
await browser.close()
