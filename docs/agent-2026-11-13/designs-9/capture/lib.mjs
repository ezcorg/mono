// SPDX-License-Identifier: AGPL-3.0-only
// What the capture scripts share: the browser (this VM's Chromium wrapper,
// a profile of our own), the demo's address, opening a page in the state
// eznote shows (the workspace, `chrome: 'window'`, the window as large as
// the viewport), the theme, and running a palette command.
import { createRequire } from 'node:module'
import path from 'node:path'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

export const here = path.dirname(fileURLToPath(import.meta.url))
export const designs = path.resolve(here, '..')
export const repo = path.resolve(designs, '../../..')
const require = createRequire(path.join(repo, 'src/typescript/markdown-editor/package.json'))
export const { chromium } = require('playwright')

/** The demo's dev server (`pnpm dev --port 5191` in markdown-editor). */
export const BASE = process.env.DEMO_URL ?? 'http://127.0.0.1:5191/'
/** Our own profile: the vault lives in its OPFS. */
export const PROFILE = process.env.DESIGNS_PROFILE ?? path.join(repo, 'tmp/designs-9-profile')
/** Where the shots and the measurements go. */
export const OUT = process.env.DESIGNS_OUT ?? path.join(designs, 'shots')

export const WIDE = { width: 1440, height: 900 }
// The narrow width: the smallest at which the rail (the outline and the
// file tree) is still drawn beside the note, found by trying (it gives up
// its room under about 700px); every pane is shot there.
export const NARROW = { width: Number(process.env.NARROW ?? 700), height: 900 }

export async function launch(viewport = WIDE, profile = PROFILE) {
    fs.mkdirSync(profile, { recursive: true })
    const context = await chromium.launchPersistentContext(profile, {
        executablePath: process.env.PW_CHROMIUM_BIN ?? '/work/bin/pw-chromium',
        headless: true,
        viewport,
        timezoneId: 'UTC',
        locale: 'en-GB',
        deviceScaleFactor: 1,
    })
    // The demo's snapshot (the package's own sources) and seed files stay out:
    // the vault is ours (seed.mjs). The demo's own switch for an import.
    // Every load starts as a fresh one: the comments panel's kept choice and
    // the window's kept width cleared (as scripts/shot.mjs does).
    await context.addInitScript(() => {
        localStorage.setItem('ezco-demo-cleared', '1')
        for (const key of Object.keys(localStorage)) if (key.startsWith('ezco-demo-window') || key.startsWith('ezco-mde-comments')) localStorage.removeItem(key)
    })
    return context
}

/** The demo's window drawn as eznote's: no page around it, as large as the
 *  viewport, square corners. Capture-only; nothing shipped changes. */
const AS_EZNOTE = `
.dev-page { padding: 0 !important; }
.dev-header, .dev-output { display: none !important; }
.mac-window { height: 100vh !important; border-radius: 0 !important; border: 0 !important; box-shadow: none !important; }
.mac-resize { display: none !important; }
`

/** A fresh page on the workspace (`?tabs`), the window as eznote's. */
export async function openWorkspace(context, { dark = false, path: note = null, query = null } = {}) {
    const page = context.pages()[0] ?? (await context.newPage())
    page.removeAllListeners?.('pageerror')
    page.on('pageerror', (e) => console.error('page error:', e.message))
    // `query` names another mode of the demo (`ws`: sharing, which is the
    // single editor, not the workspace).
    const single = !!query
    await page.goto(`${BASE}?${query ?? 'tabs'}`, { waitUntil: 'domcontentloaded' })
    await page.waitForFunction((single) => !!window.editor && (single || !!window.workspace) && !!document.querySelector('.ezco-mde-body'), single, { timeout: 120_000 })
    await page.addStyleTag({ content: AS_EZNOTE })
    if (dark) await page.locator('.theme-toggle button[aria-label="Dark"]').click()
    else await page.locator('.theme-toggle button[aria-label="Light"]').click()
    if (note && !single) await openNote(page, note)
    await settle(page)
    return page
}

/** Open `note` in the focused pane's shown tab and wait for its text. */
export async function openNote(page, note, { newTab = false } = {}) {
    await page.evaluate(([p, n]) => window.workspace.open(p, { newTab: n }), [note, newTab])
    await page.waitForFunction((p) => window.editor?.storage.persistence?.options.filepath === p && window.editor.getText().length > 0, note, { timeout: 30_000 }).catch(() => {})
}

/** Fonts in, two frames for the layout, then a little for the panes that
 *  land after an index read (the comments, the backlinks). */
export async function settle(page, ms = 600) {
    await page.evaluate(() => document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))))
    await page.waitForTimeout(ms)
}

/** Focus the note's first line of text, as a person clicks into it. */
export async function focusNote(page) {
    const text = page.locator('.ezco-mde-body:visible > :is(p, h1, h2, h3)').filter({ hasText: /\S/ }).first()
    // A click as a person's; when something lies over the note (the
    // palette's list), the editor's own focus instead.
    const clicked = (await text.count())
        ? await text.click({ position: { x: 2, y: 4 }, timeout: 3000 }).then(() => true, () => false)
        : await page.locator('.ezco-mde-body:visible').first().click({ position: { x: 40, y: 20 }, timeout: 3000 }).then(() => true, () => false)
    if (!clicked) await page.evaluate(() => window.editor.commands.focus('start'))
}

/** A palette command by name (⇧⌘P, type, Enter). */
export async function command(page, name) {
    await focusNote(page)
    await page.keyboard.press('Control+Shift+KeyP')
    await page.waitForFunction(() => document.activeElement?.classList.contains('cm-toolbar-input'), null, { timeout: 5000 })
    await page.keyboard.type(name, { delay: 5 })
    await page.waitForFunction((n) => [...document.querySelectorAll('.cm-search-result-label')].some((r) => r.textContent?.includes(n)), name, { timeout: 5000 })
    await page.keyboard.press('Enter')
    await settle(page, 400)
}

export function ensureDir(dir) {
    fs.mkdirSync(dir, { recursive: true })
    return dir
}
