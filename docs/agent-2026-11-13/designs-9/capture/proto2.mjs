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
        // A menu's two marks, when a menu is open: the keyboard's row and the
        // pointer's.
        const key = [...document.querySelectorAll('.mi.is-key')].map((r) => r.getAttribute('aria-label')).join(' › ')
        const hover = [...document.querySelectorAll('.mi.is-hover')].map((r) => r.getAttribute('aria-label')).join(' › ')
        const marks = document.querySelector('.menu, .bar') ? ` {keys: ${key || 'none'}; pointer: ${hover || 'none'}}` : ''
        const said = (document.getElementById('said')?.textContent ?? '') + marks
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
    if (run('menus')) {
        await rest('menus')
        const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
        await page.goto(url('menus'))
        const handle = page.locator('p[data-b="2"] .handle')
        const row = (label) => page.locator(`.mi[aria-label="${label}"]`).last()
        // Select the nested list's lines, as the current shot does.
        const selectList = (p) => p.evaluate(() => { const lis = [...document.querySelectorAll('li')]; const a = lis.find((l) => l.textContent.startsWith('The long-handled')), b = lis.find((l) => l.textContent.startsWith('Fit them')); const r = document.createRange(); r.setStart(a.firstChild, 4); r.setEnd(b.firstChild, b.firstChild.length); getSelection().removeAllRanges(); getSelection().addRange(r); document.getElementById('note').focus() })
        await walk(page, 'menus', [
            // The block menu by the pointer: nothing chosen; pointing marks a row and moves nothing.
            ['press the paragraph’s handle', (p) => p.locator('p[data-b="2"]').hover().then(() => handle.click())],
            ['point at “Copy link to block”', () => row('Copy link to block').hover()],
            'ArrowDown', 'ArrowDown',
            ['point at “Turn into heading”, wait', (p) => row('Turn into heading').hover().then(() => p.waitForTimeout(400))],
            'ArrowRight', 'ArrowDown', 'ArrowLeft', 'Escape',
            // The block menu by the keys: the first row chosen; the disabled row; Delete last.
            ['caret in the last paragraph', (p) => p.locator('p[data-b="3"]').click({ position: { x: 200, y: 12 } })],
            'Control+/', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'Enter', 'End', 'Escape',
            // The selection bar by the keys: Shift+F10, the first button chosen; the submenu beside the selection.
            ['select the nested list', selectList], 'Shift+F10', 'ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowRight', 'Enter', 'ArrowDown', 'Escape', 'Escape',
            // By the pointer: the bar shows, nothing chosen, the focus stays in the note.
            ['drag over a line', async (p) => { const b = await p.locator('p[data-b="3"]').boundingBox(); await p.mouse.move(b.x + 40, b.y + 14); await p.mouse.down(); await p.mouse.move(b.x + 320, b.y + 14, { steps: 6 }); await p.mouse.up(); await p.waitForTimeout(60) }],
            ['press Bold', () => row('Bold').click()],
        ], { x: 0, y: 0, width: 1440, height: 640 })
        await page.close()
        for (const [tag, size] of [['narrow', { width: 700, height: 900 }], ['phone', { width: 480, height: 800 }]]) {
            const p2 = await browser.newPage({ viewport: size })
            await p2.goto(url('menus'))
            await p2.locator('p[data-b="2"]').click({ position: { x: 120, y: 12 } })
            await p2.keyboard.press('Control+/')
            await p2.keyboard.press('ArrowRight')
            await p2.waitForTimeout(80)
            await shot(p2, `menus-open-${tag}`)
            await p2.close()
        }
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
