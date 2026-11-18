// SPDX-License-Identifier: AGPL-3.0-only
// Crops of the wide shots, so a pane can be compared at full size on the
// page: each scene's (or mock-up's) region of the 1440 window, cut by
// Chromium from the PNG (no image library needed). Writes
// shots/crop-<file>.png beside the full shots, which stay linked.
//
//   node crop.mjs
import fs from 'node:fs'
import path from 'node:path'
import { chromium, OUT } from './lib.mjs'

// The region of the 1440×900 window each pane lives in, by file prefix.
export const REGIONS = {
    'panebar-': { x: 0, y: 0, width: 1440, height: 140 },
    'tabs8-': { x: 0, y: 0, width: 1440, height: 140 },
    'mock-panebar-a-': { x: 0, y: 0, width: 1440, height: 140 },
    'mock-panebar-b-': { x: 0, y: 0, width: 1440, height: 240 },
    'files-': { x: 0, y: 0, width: 700, height: 900 },
    'mock-files-': { x: 0, y: 0, width: 700, height: 900 },
    'outline-': { x: 0, y: 0, width: 700, height: 520 },
    'mock-outline-': { x: 0, y: 0, width: 700, height: 520 },
    'mock-rail-': { x: 0, y: 0, width: 700, height: 520 },
    'links-': { x: 300, y: 360, width: 840, height: 540 },
    'mock-links-a-': { x: 0, y: 0, width: 840, height: 560 },
    'mock-links-b-': { x: 240, y: 300, width: 840, height: 600 },
    'comments-': { x: 600, y: 0, width: 840, height: 900 },
    'mock-comments-': { x: 600, y: 0, width: 840, height: 900 },
    'history-': { x: 240, y: 0, width: 1200, height: 600 },
    'settings-': { x: 0, y: 0, width: 900, height: 560 },
    'mock-settings-': { x: 540, y: 0, width: 900, height: 900 },
    'palette-': { x: 0, y: 0, width: 900, height: 500 },
    'mock-palette-': { x: 0, y: 0, width: 900, height: 500 },
    'selection-menu-': { x: 240, y: 100, width: 900, height: 620 },
    'mock-selection-': { x: 240, y: 60, width: 900, height: 620 },
    'block-menu-': { x: 0, y: 0, width: 900, height: 620 },
    'mock-blockmenu-': { x: 0, y: 0, width: 900, height: 620 },
    'doodle-': { x: 240, y: 0, width: 1200, height: 700 },
    'mock-doodle-': { x: 240, y: 0, width: 1200, height: 700 },
    'history-shown-': { x: 240, y: 0, width: 1200, height: 600 },
    'mock-history-': { x: 240, y: 0, width: 1200, height: 600 },
}

const regionOf = (file) => {
    const keys = Object.keys(REGIONS).filter((k) => file.startsWith(k)).sort((a, b) => b.length - a.length)
    return keys.length ? REGIONS[keys[0]] : null
}

const files = fs.readdirSync(OUT).filter((f) => f.endsWith('-wide.png') && !f.startsWith('crop-') && regionOf(f))
const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_BIN ?? '/work/bin/pw-chromium', headless: true })
try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })
    for (const file of files) {
        const r = regionOf(file)
        // The PNG opened as a page: at the window's own size it lies at 0,0.
        await page.goto(`file://${path.join(OUT, file)}`)
        await page.screenshot({ path: path.join(OUT, `crop-${file}`), clip: r })
    }
    console.log('cropped', files.length)
} finally {
    await browser.close()
}
