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
    // The same region for a pane's current shot and its mock-ups, so a
    // comparison shows the same part of the window (finding 13).
    'panebar-': { x: 0, y: 0, width: 900, height: 240 },
    'tabs8-': { x: 0, y: 0, width: 900, height: 240 },
    'mock-panebar-': { x: 0, y: 0, width: 900, height: 240 },
    'files-': { x: 0, y: 0, width: 760, height: 900 },
    'mock-files-': { x: 0, y: 0, width: 760, height: 900 },
    'mock-rail-stack-': { x: 0, y: 0, width: 760, height: 900 },
    'outline-': { x: 0, y: 0, width: 760, height: 560 },
    'mock-outline-': { x: 0, y: 0, width: 760, height: 560 },
    'mock-rail-': { x: 0, y: 0, width: 760, height: 560 },
    'links-': { x: 0, y: 0, width: 1140, height: 900 },
    'mock-links-': { x: 0, y: 0, width: 1140, height: 900 },
    'comments-': { x: 300, y: 0, width: 1140, height: 900 },
    'mock-comments-': { x: 300, y: 0, width: 1140, height: 900 },
    'history-': { x: 300, y: 0, width: 1140, height: 640 },
    'history-shown-': { x: 300, y: 0, width: 1140, height: 640 },
    'mock-history-': { x: 300, y: 0, width: 1140, height: 640 },
    'settings-': { x: 0, y: 0, width: 1440, height: 600 },
    'mock-settings-': { x: 0, y: 0, width: 1440, height: 600 },
    'palette-': { x: 0, y: 0, width: 900, height: 500 },
    'mock-palette-': { x: 0, y: 0, width: 900, height: 500 },
    'selection-menu-': { x: 240, y: 0, width: 1000, height: 640 },
    'mock-selection-': { x: 240, y: 0, width: 1000, height: 640 },
    'block-menu-': { x: 0, y: 0, width: 900, height: 640 },
    'mock-blockmenu-': { x: 0, y: 0, width: 900, height: 640 },
    'doodle-': { x: 240, y: 0, width: 1200, height: 700 },
    'mock-doodle-': { x: 240, y: 0, width: 1200, height: 700 },
    'mock-states-': { x: 0, y: 0, width: 760, height: 320 },
    'proto-panebar-': { x: 0, y: 0, width: 1440, height: 160 },
    'proto-rail-': { x: 0, y: 0, width: 760, height: 900 },
    'proto-history-': { x: 300, y: 0, width: 1140, height: 640 },
    'proto-comments-': { x: 300, y: 0, width: 1140, height: 900 },
    'proto-links-': { x: 300, y: 0, width: 900, height: 900 },
    'proto-menus-': { x: 0, y: 0, width: 1440, height: 640 },
}

const regionOf = (file) => {
    // The second round's shots of the real app with the override (`sys-…`)
    // take their pane's region.
    file = file.replace(/^sys-/, '')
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
