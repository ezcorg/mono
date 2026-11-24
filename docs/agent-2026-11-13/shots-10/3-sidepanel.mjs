#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Mission 10, item 3, as built: the side panel's button at the start of
// the tab bar. The same scenes and clips as the befores `3-proposals.mjs`
// took (so the contact sheet pairs them), and the states that are new:
// the keyboard's focus, the drawer in a narrow pane, a split, the single
// editor.
//
//   node 3-sidepanel.mjs [--base http://127.0.0.1:5173] [--out /work/handoff/shots-10] [--suffix after]
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const editorPkg = path.resolve(here, '../../../src/typescript/markdown-editor/package.json')
const { chromium } = createRequire(editorPkg)('playwright')
const arg = (name, fallback) => {
  const i = process.argv.indexOf(name)
  return i >= 0 ? process.argv[i + 1] : fallback
}
const base = arg('--base', 'http://127.0.0.1:5173')
const out = arg('--out', '/work/handoff/shots-10')
const suffix = arg('--suffix', 'after')

/** The button drawn now (every tab's toolbar has one; only the shown tab's bar is drawn). */
const TOGGLE = '.ezco-mde-side-toggle:visible'

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_BIN ?? '/work/bin/pw-chromium' })
try {
  // (`nopeer`: the page the befores were taken on. Since item 5 the plain
  // workspace shares, which gives a note an id in its front matter: a
  // faint line over its first heading that is no part of this item.)
  const open = async (width, height, theme, query = '?tabs&nopeer') => {
    const page = await browser.newPage({ viewport: { width, height }, colorScheme: theme })
    await page.goto(`${base}/${query}`, { waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() => !!window.editor && window.editor.getText().length > 0, null, { timeout: 20000 })
    await page.locator(TOGGLE).first().waitFor({ timeout: 10000 })
    await page.waitForTimeout(700)
    if (theme === 'dark') await page.evaluate(() => { document.documentElement.setAttribute('data-theme', 'dark'); window.editor.commands.setCodeblockTheme({ dark: true }) })
    // The demo's page header out of the picture: the window is the subject.
    await page.addStyleTag({ content: '.dev-header, .dev-output { display: none !important } .dev-page { padding-top: 12px !important }' })
    // A fresh page each time, but the wish is kept in the vault: start shown.
    if (await page.locator(TOGGLE).first().getAttribute('aria-pressed') === 'false' && width >= 1000) {
      await page.locator(TOGGLE).first().click()
      await page.waitForTimeout(300)
    }
    return page
  }
  const clip = async (page, name, width, height = 480) => {
    const box = await page.locator('.mac-window').first().boundingBox()
    await page.screenshot({ path: path.join(out, `${name}-${suffix}.png`), clip: { x: Math.max(0, box.x - 8), y: Math.max(0, box.y - 8), width: Math.min(width, box.width + 16), height: Math.min(height, box.height + 16) } })
    console.log(`${name}-${suffix}.png`)
  }

  for (const theme of ['light', 'dark']) {
    const page = await open(1400, 500, theme)
    // Shown, the pointer on the button (before: the pointer over the
    // panel, which is what drew the old chevron).
    await page.locator(TOGGLE).first().hover()
    await page.waitForTimeout(250)
    await clip(page, `3-sidepanel-${theme}-shown-hover`, 780)
    // Shown, at rest.
    await page.mouse.move(700, 300)
    await page.waitForTimeout(250)
    await clip(page, `3-sidepanel-${theme}-shown-rest`, 780)
    // Hidden.
    await page.locator(TOGGLE).first().click()
    await page.mouse.move(700, 300)
    await page.waitForTimeout(350)
    await clip(page, `3-sidepanel-${theme}-hidden`, 780)
    // The keyboard's focus on it, with the ring a person sees. (Tab from
    // the note's side reaches it through the field, whose list opens on
    // focus and stays drawn after Tab moves on: an older bug, in
    // SESSION.md, kept out of this picture. So the focus is put on the
    // button right after a key press, which the browser counts as the
    // keyboard's; the script checks that the ring is drawn.)
    await page.locator(TOGGLE).first().click()
    await page.mouse.move(700, 300)
    await page.keyboard.press('Shift')
    const ring = await page.evaluate(() => {
      const toggle = [...document.querySelectorAll('.ezco-mde-side-toggle')].find((b) => b.offsetParent !== null)
      toggle.focus()
      return toggle.matches(':focus-visible')
    })
    if (!ring) throw new Error('the side panel button did not take the keyboard’s focus ring')
    await page.waitForTimeout(250)
    await clip(page, `3-sidepanel-${theme}-shown-focus`, 780)
    await page.close()
  }

  // Narrow panes: no panel at rest; the same button opens it over the note.
  for (const [theme, width, label] of [['light', 700, 'narrow'], ['dark', 700, 'narrow'], ['light', 480, '480']]) {
    const page = await open(width, 500, theme)
    if (theme === 'light') await clip(page, `3-sidepanel-light-${label}-rest`, width + 16)
    await page.locator(TOGGLE).first().click()
    await page.waitForTimeout(500)
    await page.mouse.move(width - 60, 300)
    await clip(page, `3-sidepanel-${theme}-${label}-drawer`, width + 16)
    await page.keyboard.press('Escape')
    await page.close()
  }

  // A split: each pane has its button; both are narrow here (drawers).
  {
    const page = await open(1400, 500, 'light')
    await page.evaluate(async () => {
      const pane = window.workspace.split('row')
      window.workspace.open('embeds.md', { pane })
    })
    await page.waitForTimeout(1500)
    await page.mouse.move(700, 300)
    await clip(page, '3-sidepanel-light-split', 1416)
    await page.close()
  }

  // The single editor (no workspace): the button left of its field.
  for (const theme of ['light', 'dark']) {
    const page = await open(1400, 500, theme, '?notabs&nopeer')
    await page.mouse.move(700, 300)
    await clip(page, `3-sidepanel-${theme}-single`, 1416, 220)
    await page.close()
  }
} finally {
  await browser.close()
}
