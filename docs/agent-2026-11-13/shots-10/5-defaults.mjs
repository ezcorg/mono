#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// ==============================================================================
// Mission 10, item 5: the demo's defaults, shot before and after
// ==============================================================================
//
//   CHROMIUM_BIN=/work/bin/pw-chromium node docs/agent-2026-11-13/shots-10/5-defaults.mjs \
//       --base http://127.0.0.1:5174/ --suffix before|after \
//       [--out /work/handoff/shots-10] [--theme light|dark] [--only <scene>]
//
// The maintainer: "`markdown-editor` demo: peer support, and tabs and splits
// should be enabled by default. (?peer can still be a place to see multiple
// editors at once)." The pictures, each light and dark at 1400 px, the
// page's header in them (it names the modes):
//
// - `plain` (before and after): the plain URL as it opens.
// - after only:
//   - `palette-share`: the plain URL's palette with "share" typed (the
//     sharing commands and "Open a peer pane" are there);
//   - `peer-live`: the plain URL with a peer pane opened from the palette,
//     the note shared from its tab, the link opened in the peer, both live
//     and a sentence typed on each side shown on the other;
//   - `peer`: `?peer`, the two editors side by side, as it was;
//   - `notabs-nopeer`: `?notabs&nopeer`, the page as it was before.
//
// Driven as a person drives it: the palette by its key, the command's name
// typed, the share dialog by Tab and Enter, the link pasted into the
// peer's field. The page is read only to wait (the note loaded, both sides
// live, the words arrived). Each scene is a fresh browser context.
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import fs from 'node:fs'

const here = path.dirname(fileURLToPath(import.meta.url))
const editorDir = path.join(here, '..', '..', '..', 'src', 'typescript', 'markdown-editor')
const { chromium } = createRequire(path.join(editorDir, 'package.json'))('playwright')

const args = process.argv.slice(2)
const opt = (name, fallback) => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : fallback
}
const base = opt('--base', 'http://127.0.0.1:5174/')
const suffix = opt('--suffix', 'after')
const out = opt('--out', '/work/handoff/shots-10')
const themes = opt('--theme', null) ? [opt('--theme')] : ['light', 'dark']
const only = opt('--only', null)
if (suffix !== 'before' && suffix !== 'after') throw new Error('--suffix before|after')
fs.mkdirSync(out, { recursive: true })

const browser = await chromium.launch(process.env.CHROMIUM_BIN ? { executablePath: process.env.CHROMIUM_BIN } : {})
const written = []

/** A fresh context on the demo at `query`, in `theme`: the editor made,
 *  its note read, its comments in, the fonts loaded, the editor idle. */
async function open(theme, query, { width = 1400, height = 900 } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme, permissions: ['clipboard-read', 'clipboard-write'] })
  const page = await context.newPage()
  page.on('pageerror', (e) => console.error('page error:', e.message))
  await page.goto(`${base}${query}`, { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => !!window.editor && document.querySelector('.ezco-mde-body') && window.editor.getText().length > 0, null, { timeout: 60000 })
  // The theme. On the tree the befores were taken from, the title bar's
  // three-part switch is pressed. Since item 1 there is no switch: the
  // theme is a setting whose default, auto, follows the system, which
  // here is this context's colour scheme: nothing to press.
  const toggle = page.getByRole('radio', { name: theme === 'dark' ? 'Dark' : 'Light' }).first()
  if ((await page.locator('.theme-toggle').count()) > 0) {
    await toggle.click()
    await page.waitForFunction((t) => document.documentElement.getAttribute('data-theme') === t, theme)
  }
  await page.evaluate(() => document.fonts.ready)
  await idle(page)
  return { context, page }
}

/** Until the page's editor has nothing under way (its test surface). */
const idle = (page) => page.evaluate(() => window.editor.storage.testing?.whenIdle?.()).catch(() => {})

/** Two frames, so what is shot is drawn. */
const frames = (page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))

async function shot(page, name) {
  await frames(page)
  const file = path.join(out, `5-${name}-${suffix}.png`)
  await page.screenshot({ path: file })
  written.push(file)
  console.log('wrote', file)
}

/** The palette's command mode by its key, from the note (a click in its
 *  first line first, as a person would), then `text` typed. */
async function palette(page, text) {
  await page.locator('.ezco-mde-body:visible > :is(p, h1, h2, h3)').filter({ hasText: /\S/ }).first().click({ position: { x: 2, y: 4 } })
  await page.waitForFunction(() => document.activeElement === window.editor.view.dom)
  await page.keyboard.press('Control+Shift+KeyP')
  await page.waitForFunction(() => document.activeElement?.classList.contains('cm-toolbar-input'))
  await page.keyboard.type(text, { delay: 30 })
}

const rowShown = (page, name) => page.waitForFunction((n) => [...document.querySelectorAll('.cm-search-result-label')].some((row) => row.textContent?.includes(n)), name)

const scenes = {
  // The plain URL as it opens.
  async plain(theme) {
    const { context, page } = await open(theme, '')
    await shot(page, `plain-${theme}`)
    await context.close()
  },
  // Its palette with "share" typed.
  async 'palette-share'(theme) {
    const { context, page } = await open(theme, '')
    await palette(page, 'share')
    await rowShown(page, 'Share this note')
    await shot(page, `plain-${theme}-palette-share`)
    await context.close()
  },
  // A peer pane opened, the note shared from its tab, joined and live.
  async 'peer-live'(theme) {
    const { context, page } = await open(theme, '')
    await palette(page, 'Open a peer pane')
    await rowShown(page, 'Open a peer pane')
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => !!window.peer)
    // Share this note…: Tab to "Who may", ↓ twice to "edit", Enter; the
    // link selected in the dialog, copied, the dialog closed.
    await palette(page, 'Share this note')
    await rowShown(page, 'Share this note')
    await page.keyboard.press('Enter')
    await page.locator('.ezco-mde-share-dialog').waitFor()
    await page.waitForFunction(() => !!document.activeElement?.closest('.ezco-mde-share-dialog'))
    await page.keyboard.press('Tab')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => {
      const field = document.querySelector('.ezco-mde-share-link')
      return !!field && document.activeElement === field && field.selectionEnd > field.selectionStart
    }, null, { timeout: 15000 })
    await page.keyboard.press('Control+KeyC')
    await page.keyboard.press('Escape')
    // In the peer: its field, the link pasted, Enter on "Open share link".
    await page.locator('.mac-window--peer .cm-toolbar-input').first().click()
    await page.keyboard.press('Control+KeyV')
    await page.waitForFunction(() => [...document.querySelectorAll('.cm-search-results .cm-search-result.selected, .cm-search-results [aria-selected="true"]')].some((row) => /Open share link/.test(row.textContent ?? '')))
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => window.peer.getText().trim().length > 0, null, { timeout: 30000 })
    await page.waitForFunction(() => window.editors.every((editor) => editor.storage.liveSession?.live), null, { timeout: 30000 })
    // A sentence from each side, at the end of the note's first paragraph.
    const type = async (scope, words) => {
      const line = page.locator(`${scope} .ezco-mde-body:visible > p`).filter({ hasText: /\S/ }).first()
      await line.click()
      await page.keyboard.press('End')
      await page.keyboard.type(words, { delay: 20 })
    }
    await type('.mac-window:not(.mac-window--peer)', ' Typed in the tab.')
    await page.waitForFunction(() => window.peer.getText().includes('Typed in the tab.'), null, { timeout: 15000 })
    await type('.mac-window--peer', ' Typed in the peer.')
    await page.waitForFunction(() => window.editors[0].getText().includes('Typed in the peer.'), null, { timeout: 15000 })
    await shot(page, `plain-${theme}-peer-live`)
    await context.close()
  },
  // `?peer`: two editors side by side, as before.
  async peer(theme) {
    const { context, page } = await open(theme, '?peer')
    await page.waitForFunction(() => (window.editors ?? []).length === 2)
    await shot(page, `peer-${theme}`)
    await context.close()
  },
  // `?notabs&nopeer`: the page as it was.
  async 'notabs-nopeer'(theme) {
    const { context, page } = await open(theme, '?notabs&nopeer')
    await shot(page, `notabs-nopeer-${theme}`)
    await context.close()
  },
}

try {
  for (const theme of themes) {
    for (const [name, scene] of Object.entries(scenes)) {
      if (only && only !== name) continue
      // Before the change only the plain page is a "before" of anything.
      if (suffix === 'before' && name !== 'plain') continue
      await scene(theme)
    }
  }
} finally {
  await browser.close()
}
console.log(`${written.length} pictures in ${out}`)
