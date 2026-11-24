// SPDX-License-Identifier: AGPL-3.0-only
// What item 6's two capture scripts (6-menus.mjs, 6-doodle.mjs) share: the
// browser, the demo opened as eznote shows it (the workspace, the window as
// large as the viewport), a small vault of our own written through the
// demo's file system, the four conditions, and a clipped shot.
//
//   CHROMIUM_BIN=/work/bin/pw-chromium node 6-menus.mjs --base http://127.0.0.1:5175/ --suffix after
//
// Every condition gets a fresh browser context, so the vault (the OPFS of
// that context) starts empty and a run never sees the one before.
import { createRequire } from 'node:module'
import path from 'node:path'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(here, '../../..')
const { chromium } = createRequire(path.join(repo, 'src/typescript/markdown-editor/package.json'))('playwright')

const args = process.argv.slice(2)
const opt = (name, fallback) => {
    const i = args.indexOf(name)
    return i >= 0 ? args[i + 1] : fallback
}
/** The demo's dev server (`pnpm dev` in markdown-editor). */
export const BASE = opt('--base', 'http://127.0.0.1:5173/')
/** `before` or `after`: the end of every file's name. */
export const SUFFIX = opt('--suffix', 'after')
/** Where the shots go. */
export const OUT = opt('--out', '/work/handoff/shots-10')
/** Only the conditions and states named (`--only dark-narrow`), for a retake. */
const ONLY = opt('--only', '')

export const CONDITIONS = [
    { theme: 'light', width: 1400, tag: '' },
    { theme: 'dark', width: 1400, tag: '' },
    { theme: 'light', width: 700, tag: '-narrow' },
    { theme: 'dark', width: 700, tag: '-narrow' },
].filter((c) => !ONLY || `${c.theme}${c.tag || '-wide'}`.includes(ONLY))
const HEIGHT = 900

// ------------------------------------------------------------------------------
// The vault: two notes of a garden, as mission 9's designs drew them
// ------------------------------------------------------------------------------

export const PLAN = 'Pruning plan.md'
export const MAP = 'Orchard map.md'
export const FILES = {
    [PLAN]: [
        '## Tools and timing',
        '',
        'Most of the work waits until the leaves are down, but two jobs cannot.',
        '',
        '- Secateurs, cleaned and sharpened',
        '- The long-handled loppers',
        '    - New blades ordered from Hedgerow nursery',
        '        - Expected before the 30th',
        '        - Fit them the weekend after',
        '- A pruning saw for anything over 2 cm',
        '',
        'Is it worth grafting a second variety onto the Bramley? Marek thinks so; the research is less sure.',
        '',
        'Cut the hawthorn back before the birds start nesting in March.',
        '',
    ].join('\n'),
    [MAP]: ['# Orchard map', '', 'Where each tree stands, drawn from the gate. The [[Pruning plan]] follows this order.', '', '```doodle orchard-map.svg', '```', ''].join('\n'),
}

// ------------------------------------------------------------------------------
// The page
// ------------------------------------------------------------------------------

/** The demo's window drawn as eznote's: no page around it, as large as the
 *  viewport, square corners. Capture-only; nothing shipped changes. */
const AS_EZNOTE = `
.dev-page { padding: 0 !important; }
.dev-header, .dev-output { display: none !important; }
.mac-window { height: 100vh !important; border-radius: 0 !important; border: 0 !important; box-shadow: none !important; }
.mac-resize { display: none !important; }
`

/** Fonts in, two frames for the layout, then a moment for what lands after. */
export async function settle(page, ms = 400) {
    await page.evaluate(() => document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))))
    await page.waitForTimeout(ms)
}

/**
 * Run `scene(page, condition, shoot)` once per condition, each in a fresh
 * context with the vault written and `note` open. `shoot(name, clip)`
 * writes `<name>-<theme>[-narrow]…-<suffix>.png`: the name's `{c}` is
 * replaced by the condition (`6-selection-{c}-open`).
 */
export async function eachCondition(note, scene, conditions = CONDITIONS) {
    fs.mkdirSync(OUT, { recursive: true })
    const browser = await chromium.launch(process.env.CHROMIUM_BIN ? { executablePath: process.env.CHROMIUM_BIN } : {})
    try {
        for (const condition of conditions) {
            const context = await browser.newContext({ viewport: { width: condition.width, height: HEIGHT }, colorScheme: condition.theme, deviceScaleFactor: 1, locale: 'en-GB', timezoneId: 'UTC' })
            // The demo's own seeds stay out: the vault is ours.
            await context.addInitScript(() => localStorage.setItem('ezco-demo-cleared', '1'))
            const page = await context.newPage()
            page.on('pageerror', (e) => console.error('page error:', e.message))
            // (`nopeer`: the page the befores were taken on; since item 5
            // the plain workspace shares, and a shared note is given an id
            // in its front matter, a faint line over its first heading.)
            await page.goto(`${BASE}?tabs&nopeer`, { waitUntil: 'domcontentloaded' })
            await page.waitForFunction(() => !!window.editor && !!window.workspace && !!document.querySelector('.ezco-mde-body'), null, { timeout: 120_000 })
            await page.addStyleTag({ content: AS_EZNOTE })
            // The theme: the context's colour scheme is the condition's, and
            // the demo follows it (`appearance.theme` is `auto` in a fresh
            // vault). A tree from before mission 10's item 1 still has the
            // title bar's toggle, pressed there as a person would.
            const toggle = page.locator(`.theme-toggle button[aria-label="${condition.theme === 'dark' ? 'Dark' : 'Light'}"]`)
            if (await toggle.count()) await toggle.click()
            for (const [file, text] of Object.entries(FILES)) await page.evaluate(([p, t]) => window.editor.storage.persistence.options.fs.writeFile(p, t), [file, text])
            await page.evaluate((p) => window.workspace.open(p), note)
            await page.waitForFunction((p) => window.editor?.storage.persistence?.options.filepath === p && window.editor.getText().length > 0, note, { timeout: 30_000 })
            await settle(page, 800)
            const shoot = async (name, clip) => {
                const file = `${name.replace('{c}', `${condition.theme}${condition.tag}`)}-${SUFFIX}.png`
                await page.screenshot({ path: path.join(OUT, file), ...(clip ? { clip } : {}) })
                console.log('wrote', file)
            }
            await scene(page, condition, shoot)
            await context.close()
        }
    } finally {
        await browser.close()
    }
}

/** The box around every element `selectors` match (those drawn), `pad`
 *  wider on each side, held inside the window: what a shot is cropped to. */
export async function boxAround(page, selectors, pad = 24) {
    const size = page.viewportSize()
    const box = await page.evaluate((selectors) => {
        let l = Infinity, t = Infinity, r = -Infinity, b = -Infinity
        for (const selector of selectors) {
            for (const el of document.querySelectorAll(selector)) {
                const rect = el.getBoundingClientRect()
                if (!rect.width || !rect.height) continue
                l = Math.min(l, rect.left); t = Math.min(t, rect.top); r = Math.max(r, rect.right); b = Math.max(b, rect.bottom)
            }
        }
        return Number.isFinite(l) ? { l, t, r, b } : null
    }, selectors)
    if (!box) return undefined
    const pads = typeof pad === 'number' ? { l: pad, t: pad, r: pad, b: pad } : pad
    const x = Math.max(0, Math.floor(box.l - pads.l))
    const y = Math.max(0, Math.floor(box.t - pads.t))
    return { x, y, width: Math.min(size.width, Math.ceil(box.r + pads.r)) - x, height: Math.min(size.height, Math.ceil(box.b + pads.b)) - y }
}
