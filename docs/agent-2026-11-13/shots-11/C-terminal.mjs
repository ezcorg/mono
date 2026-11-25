// SPDX-License-Identifier: AGPL-3.0-only
// Item C's shots (mission 11): a terminal block in the editor's demo, before
// and after its history is kept.
//
//   CHROMIUM_BIN=/work/bin/pw-chromium node C-terminal.mjs \
//       --base http://127.0.0.1:5183/ --suffix before|after --out <dir> [--only dark-narrow]
//
// `--out` has no default: name the directory (the hand-off's, or a scratch
// one for a retake you want to look at first).
//
// The scene, the same on both trees: a note with one terminal fence, in a
// vault of our own. Light and dark, 1400 and 700.
//
// - `open`: the note as first opened. Before: the demo has no shell, and
//   the block says how to link one. After: the demo's stand-in shell.
// - `session` (after only): a few commands typed, as a person types them.
// - `reopened`: the page loaded again. Before: the same message. After:
//   the record, faded, and its rule; no shell started.
// - `new-session` (after only): a key pressed, a command run under the rule.
// - `noshell` (after only): the same note in an editor with no shell
//   (`?noshell`): the record read-only.
// - `menu` (after only): the block's menu with "Clear history".
// - `setting` (after only): the settings page's row, Notes, Terminal.
// - `whole`: the window, for context.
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
const BASE = opt('--base', 'http://127.0.0.1:5183/')
const SUFFIX = opt('--suffix', 'after')
const OUT = opt('--out', '')
const ONLY = opt('--only', '')
if (!OUT) {
    console.error('usage: C-terminal.mjs --base <url> --suffix before|after --out <dir> [--only dark-narrow]')
    process.exit(64)
}

const CONDITIONS = [
    { theme: 'light', width: 1400, tag: '' },
    { theme: 'dark', width: 1400, tag: '' },
    { theme: 'light', width: 700, tag: '-narrow' },
    { theme: 'dark', width: 700, tag: '-narrow' },
].filter((c) => !ONLY || `${c.theme}${c.tag || '-wide'}`.includes(ONLY))
const HEIGHT = 900

const NOTE = 'Release checklist.md'
const TEXT = ['# Release checklist', '', 'Run the checks from the repository before tagging.', '', '```terminal', '```', '', 'Then write the notes for the release.', ''].join('\n')

/** The demo's window drawn as eznote's: as large as the viewport. Capture-only. */
const AS_EZNOTE = `
.dev-page { padding: 0 !important; }
.dev-header, .dev-output { display: none !important; }
.mac-window { height: 100vh !important; border-radius: 0 !important; border: 0 !important; box-shadow: none !important; }
.mac-resize { display: none !important; }
`

async function settle(page, ms = 400) {
    await page.evaluate(() => document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))))
    await page.waitForTimeout(ms)
}

/** The demo with `query`, the note open, the window as eznote's. */
async function openNote(page, query) {
    await page.goto(`${BASE}?${query}`, { waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() => !!window.editor && !!window.workspace && !!document.querySelector('.ezco-mde-body'), null, { timeout: 120_000 })
    await page.addStyleTag({ content: AS_EZNOTE })
    if (!(await page.evaluate((p) => window.editor.storage.persistence.options.fs.exists(p), NOTE))) await page.evaluate(([p, t]) => window.editor.storage.persistence.options.fs.writeFile(p, t), [NOTE, TEXT])
    await page.evaluate((p) => window.workspace.open(p), NOTE)
    await page.waitForFunction((p) => window.editor?.storage.persistence?.options.filepath === p && window.editor.getText().length > 0, NOTE, { timeout: 30_000 })
    await page.locator('.cm-editor[data-terminal] > .ezco-mde-terminal > *').first().waitFor({ timeout: 15_000 })
    await settle(page, 900)
}

/** The terminal's window with the paragraphs around it. */
async function clipOf(page) {
    const size = page.viewportSize()
    const box = await page.locator('.cm-editor[data-terminal]').first().boundingBox()
    if (!box) return undefined
    const x = Math.max(0, Math.floor(box.x - 72))
    const y = Math.max(0, Math.floor(box.y - 64))
    return { x, y, width: Math.min(size.width, Math.ceil(box.x + box.width + 24)) - x, height: Math.min(size.height, Math.ceil(box.y + box.height + 56)) - y }
}

fs.mkdirSync(OUT, { recursive: true })
const browser = await chromium.launch(process.env.CHROMIUM_BIN ? { executablePath: process.env.CHROMIUM_BIN } : {})
try {
    for (const condition of CONDITIONS) {
        const context = await browser.newContext({ viewport: { width: condition.width, height: HEIGHT }, colorScheme: condition.theme, deviceScaleFactor: 1, locale: 'en-GB', timezoneId: 'UTC' })
        // The demo's own seeds stay out: the vault is ours.
        await context.addInitScript(() => localStorage.setItem('ezco-demo-cleared', '1'))
        const page = await context.newPage()
        page.on('pageerror', (e) => console.error('page error:', e.message))
        const shoot = async (state, clip) => {
            const file = `C-terminal-${condition.theme}${condition.tag}-${state}-${SUFFIX}.png`
            await page.screenshot({ path: path.join(OUT, file), ...(clip ? { clip } : {}) })
            console.log('wrote', file)
        }
        const hasShell = () => page.locator('.cm-editor[data-terminal] .xterm-screen').count()
        const type = async (line) => {
            await page.keyboard.type(line, { delay: 15 })
            await page.keyboard.press('Enter')
            await page.waitForTimeout(250)
        }

        await openNote(page, 'tabs&nopeer')
        await shoot('open', await clipOf(page))
        await shoot('whole')

        if (await hasShell()) {
            // A session, as a person types it.
            await page.locator('.cm-editor[data-terminal] .xterm-screen').click()
            await type('ls')
            await type('echo checks passed')
            await type('colours')
            await settle(page, 300)
            await shoot('session', await clipOf(page))
            // Long enough after the last output for the record to be written.
            await page.waitForTimeout(2500)
        }

        // The editor closed and opened again: the page loaded anew.
        await openNote(page, 'tabs&nopeer')
        await shoot('reopened', await clipOf(page))

        if (await hasShell()) {
            await page.locator('.cm-editor[data-terminal] .xterm-screen').click()
            await type('echo a new session')
            await settle(page, 300)
            await shoot('new-session', await clipOf(page))
            await page.waitForTimeout(2500)

            // The block's menu: Clear history.
            await page.locator('.cm-editor[data-terminal] .xterm-screen').hover()
            const glyph = page.locator('.ezco-mde-gutter .ezco-mde-block-icon[data-block-type="ezcodeBlock"]').first()
            if (await glyph.count()) {
                // (The active block's indicator stands over its glyph and
                // opens the same menu: the press lands on whichever is there.)
                await glyph.click({ force: true })
                await page.locator('.ezco-mde-context-menu').first().waitFor({ timeout: 3000 })
                await settle(page, 300)
                await shoot('menu', await clipOf(page))
                await page.keyboard.press('Escape')
            }

            // The same note where no shell is linked.
            await openNote(page, 'tabs&nopeer&noshell')
            await shoot('noshell', await clipOf(page))

            // The setting's row: Settings, Notes, the Terminal card.
            await page.evaluate(() => window.workspace.openSettings('notes'))
            const row = page.locator('.ezco-mde-settings-row', { hasText: 'Keep terminal history' }).first()
            await row.waitFor({ timeout: 5000 })
            await settle(page, 400)
            const card = await row.locator('xpath=ancestor::*[contains(@class,"ezco-mde-settings-card")][1]').boundingBox()
            const size = page.viewportSize()
            if (card) await shoot('setting', { x: Math.max(0, Math.floor(card.x - 24)), y: Math.max(0, Math.floor(card.y - 40)), width: Math.min(size.width - Math.max(0, Math.floor(card.x - 24)), Math.ceil(card.width + 48)), height: Math.ceil(card.height + 64) })
        }
        await context.close()
    }
} finally {
    await browser.close()
}
