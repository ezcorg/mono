// SPDX-License-Identifier: AGPL-3.0-only
// Walk the third round's prototypes (../prototypes/make2.mjs) by the keys
// and the pointer, and shoot them: at rest light and dark at 1440, 700 and
// 480 (and empty), hovered, and a frame per step of each walk. Each step's
// log is the key, what had the focus after it, whether a ring was drawn on
// it, and what the prototype said (its status line): shots/proto2-walks.json.
// A walk fails (exit 1) if a step leaves the focus on the body.
//
//   node ../prototypes/make2.mjs && node proto2.mjs [comments|links|menus]
import fs from 'node:fs'
import path from 'node:path'
import { chromium, designs, OUT } from './lib.mjs'

const dir = path.join(designs, 'prototypes')
const url = (name, q = '') => `file://${path.join(dir, name + '.html')}${q ? '?' + q : ''}`
const only = process.argv[2]
const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_BIN ?? '/work/bin/pw-chromium', headless: true })
const file = path.join(OUT, 'proto2-walks.json')
const walks = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {}
let lost = 0
const shot = (page, f, clip) => page.screenshot({ path: path.join(OUT, `proto-${f}.png`), ...(clip ? { clip } : {}) })
const state = (page) =>
    page.evaluate(() => {
        const el = document.activeElement
        const said = document.getElementById('said')?.textContent ?? ''
        if (!el || el === document.body) return { what: 'body', ring: false, said }
        const s = getComputedStyle(el)
        const ring = (s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0) || /0px 0px 0px 2px/.test(s.boxShadow)
        const text = (el.getAttribute('aria-label') || el.textContent || el.value || '').replace(/\s+/g, ' ').trim().slice(0, 44)
        return { what: `${el.getAttribute('role') ?? el.tagName.toLowerCase()} "${text}"`, ring, said }
    })

/** Each step: a key name, or a function (a pointer act) with a label. */
async function walk(page, name, steps, clip) {
    const log = []
    for (const [i, step] of steps.entries()) {
        let label = step
        if (Array.isArray(step)) { label = step[0]; await step[1](page) } else await page.keyboard.press(step)
        await page.waitForTimeout(80)
        const st = await state(page)
        if (st.what === 'body') lost++
        log.push({ key: label, ...st })
        await shot(page, `${name}-key-${String(i + 1).padStart(2, '0')}`, clip)
    }
    walks[name] = log
}
async function rest(name, extra = '') {
    for (const [tag, size] of [['wide', { width: 1440, height: 900 }], ['narrow', { width: 700, height: 900 }], ['phone', { width: 480, height: 800 }]]) {
        for (const theme of ['light', 'dark']) {
            const page = await browser.newPage({ viewport: size })
            await page.goto(url(name, [theme === 'dark' ? 'dark' : '', extra].filter(Boolean).join('&')))
            await page.evaluate(() => document.fonts.ready)
            await page.waitForTimeout(80)
            await shot(page, `${name}${extra ? '-' + extra : ''}-${theme}-${tag}`)
            await page.close()
        }
    }
}
const run = (n) => !only || only === n

try {
    if (run('comments')) {
        await rest('comments')
        await rest('comments', 'empty')
        const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
        await page.goto(url('comments'))
        await page.locator('.card').nth(1).hover()
        await shot(page, 'comments-hover', { x: 300, y: 0, width: 1140, height: 900 })
        await page.mouse.move(700, 880)
        await walk(page, 'comments', [
            'Tab', 'Tab', 'ArrowDown', 'Enter', 'Tab', 'Enter', 'Escape', 'r',
            ['type “Yes.”', (p) => p.keyboard.type('Yes.')], 'Control+Enter', 'r', 'Escape', 'ArrowDown', 'ArrowDown', 'Enter', 'Tab', 'Enter', 'Escape', 'Escape', 'Escape',
            'Tab', 'End', 'Enter', 'Escape', 'Escape',
            ['click the third mark', (p) => p.locator('mark[data-t="hedge"]').click()], 'Escape', 'Escape',
        ], { x: 300, y: 0, width: 1140, height: 900 })
        await page.close()
    }
    if (run('links')) {
        await rest('links')
        await rest('links', 'empty')
        await rest('links', 'many')
        const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
        await page.goto(url('links'))
        await page.locator('#sum').hover()
        await shot(page, 'links-hover', { x: 300, y: 0, width: 900, height: 900 })
        await page.mouse.move(1400, 880)
        // From the note: Tab reaches the summary (a link in the note is not a stop here).
        await page.locator('#note').focus()
        await walk(page, 'links', [
            'Tab', 'Enter', 'ArrowDown', 'ArrowDown', 'End', 'ArrowUp', 'Enter', 'ArrowUp', 'Enter', 'ArrowUp', 'Enter', 'Home', 'ArrowUp', 'Escape', 'Escape',
            ['click the summary', (p) => p.locator('#sum').click()], 'ArrowDown', 'Escape', 'Space', 'Escape',
        ], { x: 300, y: 0, width: 900, height: 900 })
        await page.close()
        const many = await browser.newPage({ viewport: { width: 1440, height: 900 } })
        await many.goto(url('links', 'many'))
        await many.locator('#note').focus()
        await walk(many, 'links-many', ['Tab', 'Enter', 'ArrowDown', 'End', 'Home'], { x: 300, y: 0, width: 900, height: 900 })
        walks['links-many-size'] = await many.evaluate(() => { const l = document.getElementById('list'); return [{ key: 'measure', what: `${l.querySelectorAll('.lk').length} rows, the list ${Math.round(l.getBoundingClientRect().height)}px, scrolls: ${l.scrollHeight > l.clientHeight}`, ring: false, said: '' }] })
        await many.close()
    }
} finally {
    await browser.close()
}
fs.writeFileSync(file, JSON.stringify(walks, null, 1))
for (const [k, v] of Object.entries(walks)) {
    if (only && k !== only && !k.startsWith(only)) continue
    console.log(k)
    for (const s of v) console.log(`  ${s.key} → ${s.what}${s.ring ? ' [ring]' : ''}${s.said ? ` · “${s.said}”` : ''}`)
}
if (lost) { console.error(`the focus fell to the body ${lost} time(s)`); process.exit(1) }
