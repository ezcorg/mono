#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// A screenshot of the demo (`pnpm dev`, http://127.0.0.1:5173) after a snippet
// has run against the editor: the way to look at what a change does, in
// light or dark, at any width, before and after.
//
//   pnpm shot out.png [--width 1400] [--height 900] [--dark] [--full]
//        [--clip .mac-window] [--eval "editor.commands.setContent('# Hi')"]
//        [--ignore-https-errors]
//
// The snippet runs in the page as the body of an async function with
// `editor` bound to `window.editor`; what it returns is printed as JSON. The
// page is loaded fresh (the demo's kept window width and comments-panel
// choice cleared) and shot once the note and its comments are in. The demo
// shows the comments work by default; `--url 'http://127.0.0.1:5173/?nocomments'`
// shoots it without. The demo's plain URL is a workspace whose editors share
// (mission 10, item 5): `editor` is the focused pane's shown tab's, and
// `--url 'http://127.0.0.1:5173/?notabs&nopeer'` shoots the single editor
// without sharing, the page as it was.
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const here = path.dirname(fileURLToPath(import.meta.url))
const { chromium } = createRequire(path.join(here, '..', 'package.json'))('playwright')

const args = process.argv.slice(2)
const out = args.find((a) => !a.startsWith('--')) ?? 'shot.png'
const opt = (name, fallback) => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : fallback
}
const flag = (name) => args.includes(name)
const url = opt('--url', 'http://127.0.0.1:5173/')

// `CHROMIUM_BIN` names a Chromium to run instead of Playwright's own (as the
// vitest configs take it).
const browser = await chromium.launch(process.env.CHROMIUM_BIN ? { executablePath: process.env.CHROMIUM_BIN } : {})
try {
  // `--ignore-https-errors`: for a machine whose proxy re-signs TLS with a
  // CA Chromium does not trust (a provider's player, pressed, loads then).
  const page = await browser.newPage({ viewport: { width: Number(opt('--width', 1400)), height: Number(opt('--height', 900)) }, colorScheme: flag('--dark') ? 'dark' : 'light', ignoreHTTPSErrors: flag('--ignore-https-errors') })
  page.on('pageerror', (e) => console.error('page error:', e.message))
  page.on('console', (m) => { if (m.type() === 'error') console.error('console:', m.text()) })
  await page.goto(url, { waitUntil: 'domcontentloaded' })
  await page.evaluate(() => { for (const key of Object.keys(localStorage)) if (key.startsWith('ezco-demo-window') || key.startsWith('ezco-mde-comments')) localStorage.removeItem(key) })
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => !!window.editor && document.querySelector('.ezco-mde-body'))
  await page.waitForFunction(() => window.editor.getText().length > 0, null, { timeout: 15000 }).catch(() => console.error('the note did not load in time'))
  // The demo shows comments unless `?nocomments`; a note may have none (the
  // sharing note of `?peer`), so their wait is short and quiet.
  await page.waitForFunction(() => (window.editor.storage.comments?.comments().length ?? 1) > 0, null, { timeout: 3000 }).catch(() => {})
  await page.waitForTimeout(500)
  if (flag('--dark')) await page.evaluate(() => { document.documentElement.setAttribute('data-theme', 'dark'); window.editor.commands.setCodeblockTheme({ dark: true }) })
  const snippet = opt('--eval', null)
  if (snippet) {
    const result = await page.evaluate(`(async () => { const editor = window.editor; ${snippet} })()`)
    if (result !== undefined) console.log(JSON.stringify(result, null, 2))
  }
  await page.waitForTimeout(400)
  const clip = opt('--clip', null)
  if (clip) await page.locator(clip).first().screenshot({ path: out })
  else await page.screenshot({ path: out, fullPage: flag('--full') })
  console.log('wrote', out)
} finally {
  await browser.close()
}
