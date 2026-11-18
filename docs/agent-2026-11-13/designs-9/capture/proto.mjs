// SPDX-License-Identifier: AGPL-3.0-only
// Drive the three prototypes (../prototypes/*.html, made by make.mjs) as a
// person would and shoot their states: at rest in the four conditions,
// hovered, each step of a keyboard walk (what has the focus, and whether a
// ring is drawn on it), the narrow fold and the two panes in motion (frames),
// and empty. Shots are shots/proto-*.png; the walks shots/proto-walks.json.
//
//   node ../prototypes/make.mjs && node proto.mjs
import fs from 'node:fs'
import path from 'node:path'
import { chromium, designs, OUT } from './lib.mjs'

const dir = path.join(designs, 'prototypes')
const url = (name, q = '') => `file://${path.join(dir, name + '.html')}${q ? '?' + q : ''}`
const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_BIN ?? '/work/bin/pw-chromium', headless: true })
const walks = {}
const shot = (page, file, clip) => page.screenshot({ path: path.join(OUT, `proto-${file}.png`), ...(clip ? { clip } : {}) })

/** What has the focus, and whether it draws a ring (an outline, or a
 *  box-shadow ring of 2px). */
const focusOf = (page) =>
    page.evaluate(() => {
        const el = document.activeElement
        if (!el || el === document.body) return { what: 'body', ring: false }
        const s = getComputedStyle(el)
        const ring = (s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0) || /0px 0px 0px 2px/.test(s.boxShadow)
        const text = (el.getAttribute('aria-label') || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 40)
        return { what: `${el.getAttribute('role') ?? el.tagName.toLowerCase()} "${text}"`, ring }
    })

async function walk(page, name, keys, clip) {
    const steps = []
    for (const [i, key] of keys.entries()) {
        await page.keyboard.press(key)
        await page.waitForTimeout(60)
        const f = await focusOf(page)
        steps.push({ key, ...f })
        await shot(page, `${name}-key-${String(i + 1).padStart(2, '0')}`, clip)
    }
    walks[name] = steps
}

async function rest(name, extra = '') {
    for (const [tag, size] of [['wide', { width: 1440, height: 900 }], ['narrow', { width: 700, height: 900 }], ['phone', { width: 480, height: 800 }]]) {
        for (const theme of ['light', 'dark']) {
            const page = await browser.newPage({ viewport: size })
            await page.goto(url(name, [theme === 'dark' ? 'dark' : '', extra].filter(Boolean).join('&')))
            await page.evaluate(() => document.fonts.ready)
            await shot(page, `${name}${extra ? '-' + extra : ''}-${theme}-${tag}`)
            await page.close()
        }
    }
}

try {
    // ---- Pane bar A
    await rest('panebar')
    await rest('panebar', 'empty')
    {
        const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
        await page.goto(url('panebar'))
        await page.locator('.tab', { hasText: 'Orchard map' }).hover()
        await shot(page, 'panebar-hover', { x: 0, y: 0, width: 900, height: 120 })
        await page.mouse.move(1400, 800)
        // From the window's start: the strip is one Tab stop (the shown tab).
        // (At 1440 the first pane, six tabs in 720px, is folded: the walk goes
        // through its three stops, its note, then the second pane's strip.)
        await walk(page, 'panebar', ['Tab', 'Tab', 'Tab', 'Tab', 'Tab', 'ArrowRight', 'ArrowRight', 'Enter', 'ArrowLeft', 'Delete', 'Escape', 'Shift+Tab'], { x: 0, y: 0, width: 1440, height: 140 })
        // The two panes: a press in the second pane's note moves the focus line.
        await page.locator('.notebody').nth(1).click()
        await shot(page, 'panebar-motion-2-focus', { x: 0, y: 0, width: 1440, height: 140 })
        // The narrow fold in motion: the window narrowed in steps.
        for (const w of [1440, 1200, 1000, 860, 700]) {
            await page.setViewportSize({ width: w, height: 400 })
            await page.waitForTimeout(80)
            await shot(page, `panebar-motion-${w}`, { x: 0, y: 0, width: w, height: 140 })
        }
        // At 700: the count, opened by the keys, a tab chosen from it.
        await page.locator('.notebody').first().click()
        await page.keyboard.press('Shift+Tab')
        const steps = []
        for (const key of ['Shift+Tab', 'Enter', 'ArrowDown', 'ArrowDown', 'Enter']) {
            await page.keyboard.press(key)
            await page.waitForTimeout(60)
            steps.push({ key, ...(await focusOf(page)) })
            await shot(page, `panebar-fold-${steps.length}`, { x: 0, y: 0, width: 700, height: 300 })
        }
        walks['panebar-fold'] = steps
        await page.close()
    }
    {
        // Forty-six tabs: the pane folds at 1440 and its list scrolls.
        const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
        await page.goto(url('panebar', 'many'))
        await page.locator('.more').first().click()
        await page.waitForTimeout(100)
        walks['panebar-many'] = await page.evaluate(() => { const l = document.querySelector('.list'); return { rows: l.querySelectorAll('.row').length, height: Math.round(l.getBoundingClientRect().height), scrolls: l.scrollHeight > l.clientHeight } })
        await shot(page, 'panebar-many', { x: 0, y: 0, width: 900, height: 700 })
        await page.close()
    }

    // ---- The rail
    await rest('rail')
    await rest('rail', 'empty')
    {
        const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
        await page.goto(url('rail'))
        walks['rail-count'] = await page.evaluate(() => ({ tree: document.querySelectorAll('#tree [role="treeitem"]').length, files: PATHS.length, long: [...document.querySelectorAll('#tree .name')].some((n) => n.scrollWidth > n.clientWidth) }))
        await page.locator('#tree .row', { hasText: 'Soil tests' }).hover()
        await shot(page, 'rail-hover', { x: 0, y: 0, width: 760, height: 900 })
        await page.mouse.move(1400, 800)
        await walk(page, 'rail', ['Tab', 'ArrowDown', 'ArrowDown', 'Enter', 'Tab', 'ArrowUp', 'ArrowLeft', 'ArrowLeft', 'ArrowRight', 'End', 'Enter', 'Escape'], { x: 0, y: 0, width: 760, height: 900 })
        // Type-ahead in the tree, and the outline after another note opened.
        await page.locator('#tree [tabindex="0"]').focus()
        await walk(page, 'rail-type', ['w', 'r'], { x: 0, y: 0, width: 760, height: 900 })
        walks['rail-outline-after'] = await page.evaluate(() => [...document.querySelectorAll('#outline .name')].map((n) => n.textContent))
        await page.close()
    }

    // ---- History A
    await rest('history')
    await rest('history', 'empty')
    {
        const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
        await page.goto(url('history'))
        await page.locator('.en').nth(2).hover()
        await shot(page, 'history-hover', { x: 300, y: 0, width: 1140, height: 640 })
        await page.mouse.move(700, 850)
        await walk(page, 'history', ['Tab', 'Tab', 'ArrowDown', 'Enter', 'Tab', 'Tab', 'Escape', 'ArrowDown', 'Escape'], { x: 300, y: 0, width: 1140, height: 640 })
        await page.close()
    }
} finally {
    await browser.close()
}
fs.writeFileSync(path.join(OUT, 'proto-walks.json'), JSON.stringify(walks, null, 1))
console.log(JSON.stringify(walks, null, 1))
