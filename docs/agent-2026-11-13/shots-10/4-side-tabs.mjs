#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Mission 10, item 4: a pane's tabs as a list in its side panel
// (`layout.tabs: side`), and the top strip they come from.
//
// One scene for both suffixes: five tabs in the demo's workspace (`?tabs`),
// one with unsaved edits, one with a long name, two of one name in two
// folders. `--suffix before` takes the top strip alone (the untouched
// tree knows no other place); `--suffix after` takes the same clips and
// then every state of the list.
//
//   node 4-side-tabs.mjs [--base http://127.0.0.1:5173] [--out /work/handoff/shots-10] [--suffix after]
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
const only = arg('--only', '')

const LONG = 'quarterly-planning-review-notes-for-the-whole-editor-team-2026.md'
/** The scene's notes beside the demo's own (`test.md`, `embeds.md`). */
const NOTES = {
  'work/notes.md': '# Work notes\n\n## Monday\n\nThe release list.\n\n## Tuesday\n\nThe review.\n',
  'home/notes.md': '# Home notes\n\n## Garden\n\nTomatoes, late.\n',
  [LONG]: '# Quarterly planning\n\n## Goals\n\nThree of them.\n\n## Risks\n\nTwo.\n',
}

/** The list's rows drawn now (a pane keeps a rail per tab; one is shown). */
const ROW = '.ezco-mde-side-tabs-row:visible'
const TOGGLE = '.ezco-mde-side-toggle:visible'

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_BIN ?? '/work/bin/pw-chromium' })
const wanted = (name) => !only || name.includes(only)
try {
  /** The demo's workspace at `width`, in `theme`, its header out of the
   *  picture; `tabs` is the place the tabs are asked to be in. */
  const open = async (width, height, theme, tabs = 'top') => {
    const page = await browser.newPage({ viewport: { width, height }, colorScheme: theme })
    // (`nopeer`: the page the befores were taken on. Since item 5 the
    // plain workspace shares by default, which gives the note an id line
    // and the bar a share indicator.)
    await page.goto(`${base}/?tabs&nopeer`, { waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() => !!window.editor && window.editor.getText().length > 0, null, { timeout: 20000 })
    await page.locator(TOGGLE).first().waitFor({ timeout: 10000 })
    await page.waitForTimeout(700)
    if (theme === 'dark') await page.evaluate(() => { document.documentElement.setAttribute('data-theme', 'dark'); window.editor.commands.setCodeblockTheme({ dark: true }) })
    await page.addStyleTag({ content: '.dev-header, .dev-output { display: none !important } .dev-page { padding-top: 12px !important }' })
    if (tabs === 'side') {
      // The setting, as the menu's row and the settings page write it.
      await page.evaluate(() => window.editor.storage.settings.set('layout.tabs', 'side'))
      await page.locator(ROW).first().waitFor({ timeout: 10000 })
    }
    return page
  }
  /** Five tabs: the demo's note (edited, its autosave off so the dot
   *  stays), the two `notes.md`, the long name, the embeds. The first is
   *  shown at the end. */
  const scene = async (page, { dirty = true } = {}) => {
    await page.evaluate(async ([notes, long]) => {
      const fs = window.editor.storage.persistence.options.fs
      for (const dir of ['work', 'home']) await fs.mkdir(dir, { recursive: true }).catch(() => {})
      for (const [file, text] of Object.entries(notes)) await fs.writeFile(file, text)
      for (const file of ['work/notes.md', 'home/notes.md', long, 'embeds.md']) {
        window.workspace.open(file, { newTab: true })
        await new Promise((resolve) => setTimeout(resolve, 350))
      }
    }, [NOTES, LONG])
    await page.waitForTimeout(600)
    await page.evaluate(async (dirty) => {
      const pane = window.workspace.panes()[0]
      pane.tabs.activate(pane.tabs.tabs()[0].id)
      await new Promise((resolve) => setTimeout(resolve, 400))
      if (!dirty) return
      // Unsaved edits that stay: this tab's autosave off, then a word typed.
      await window.editor.storage.settings.set('files.autosave', false)
    }, dirty)
    if (dirty) await edited(page, false)
    // The note back at its top: the picture is of the chrome.
    await page.evaluate(() => { for (const body of document.querySelectorAll('.ezco-mde-pane-body')) body.scrollTop = 0 })
    await page.mouse.move(900, 400)
    await page.waitForTimeout(500)
  }
  /** The shown note given an unsaved word at its end (the tab's autosave
   *  off first, so its dot stays), then put back at its top. */
  async function edited(page, autosaveOff = true) {
    if (autosaveOff) await page.evaluate(() => window.editor.storage.settings.set('files.autosave', false))
    await page.waitForTimeout(400)
    await page.evaluate(() => window.editor.commands.focus('end'))
    await page.keyboard.type(' An unsaved word.')
    await page.evaluate(() => { for (const body of document.querySelectorAll('.ezco-mde-pane-body')) body.scrollTop = 0 })
  }
  const shoot = async (page, name, clip) => {
    if (!wanted(name)) return
    await page.screenshot({ path: path.join(out, `${name}-${suffix}.png`), ...(clip ? { clip } : {}) })
    console.log(`${name}-${suffix}.png`)
  }
  /** A clip of the window from its top-left corner. */
  const corner = async (page, width, height) => {
    const box = await page.locator('.mac-window').first().boundingBox()
    return { x: Math.max(0, box.x - 8), y: Math.max(0, box.y - 8), width: Math.min(width, box.width + 16), height: Math.min(height, box.height + 16) }
  }

  // ── The top strip (the default), before and after ──
  for (const theme of ['light', 'dark']) {
    for (const [width, label] of [[1400, ''], [700, '-narrow']]) {
      if (!wanted(`4-tabs-top-${theme}${label}`)) continue
      const page = await open(width, 560, theme)
      await scene(page)
      await shoot(page, `4-tabs-top-${theme}${label}`, await corner(page, width === 1400 ? 1000 : 716, 300))
      if (width === 1400 && theme === 'light') await shoot(page, '4-tabs-top-light-window')
      await page.close()
    }
  }
  if (suffix !== 'before') {
    const settle = async (page, ms = 350) => { await page.mouse.move(900, 420); await page.waitForTimeout(ms) }
    const row = (page, n) => page.locator(ROW).nth(n)

    // ── The list: five tabs, at rest; a row pointed at; a row focused; a drag ──
    for (const theme of ['light', 'dark']) {
      if (!wanted(`4-tabs-side-${theme}`)) continue
      const page = await open(1400, 620, theme, 'side')
      await scene(page)
      await settle(page)
      const clip = await corner(page, 640, 400)
      await shoot(page, `4-tabs-side-${theme}`, clip)
      if (theme === 'light') await shoot(page, '4-tabs-side-light-window')
      // The pointer on a row that is not shown: its ×.
      await row(page, 2).hover()
      await page.waitForTimeout(250)
      await shoot(page, `4-tabs-side-${theme}-hover`, clip)
      // The pointer on the × itself.
      await row(page, 2).locator('.ezco-mde-side-tabs-close').hover()
      await page.waitForTimeout(250)
      await shoot(page, `4-tabs-side-${theme}-hover-close`, clip)
      await settle(page)
      // The keyboard's focus: Tab stops on the shown row; ↓ twice from it.
      await page.keyboard.press('Shift')
      const ring = await page.evaluate(() => {
        const shown = [...document.querySelectorAll('.ezco-mde-side-tabs-row[aria-selected="true"]')].find((r) => r.offsetParent !== null)
        shown.focus()
        return shown.matches(':focus-visible')
      })
      if (!ring) throw new Error('the shown row did not take the keyboard’s focus ring')
      await page.waitForTimeout(200)
      await shoot(page, `4-tabs-side-${theme}-focus-shown`, clip)
      await page.keyboard.press('ArrowDown')
      await page.keyboard.press('ArrowDown')
      await page.waitForTimeout(200)
      await shoot(page, `4-tabs-side-${theme}-focus`, clip)
      await page.keyboard.press('End')
      await page.keyboard.press('ArrowDown')
      await page.waitForTimeout(200)
      await shoot(page, `4-tabs-side-${theme}-focus-new`, clip)
      // A drag under way: the first row carried below the third, the line
      // where it will land. (The focus back in the note first, where it
      // is when a person reaches for a row.)
      await page.evaluate(() => window.editor.commands.focus())
      await page.evaluate(() => { for (const body of document.querySelectorAll('.ezco-mde-pane-body')) body.scrollTop = 0 })
      const from = await row(page, 0).boundingBox()
      const to = await row(page, 2).boundingBox()
      await page.mouse.move(from.x + 60, from.y + 14)
      await page.mouse.down()
      await page.mouse.move(from.x + 64, from.y + 30, { steps: 4 })
      await page.mouse.move(from.x + 64, to.y + to.height - 5, { steps: 6 })
      await page.waitForTimeout(250)
      await shoot(page, `4-tabs-side-${theme}-drag`, clip)
      await page.keyboard.press('Escape')
      await page.mouse.up()
      await page.close()
    }

    // ── Thirty tabs: the list scrolls in its section, the outline keeps its room ──
    for (const theme of ['light', 'dark']) {
      if (!wanted(`4-tabs-side-${theme}-thirty`)) continue
      const page = await open(1400, 620, theme, 'side')
      await page.evaluate(async () => {
        const fs = window.editor.storage.persistence.options.fs
        await fs.mkdir('journal', { recursive: true }).catch(() => {})
        const pane = window.workspace.panes()[0]
        for (let day = 1; day <= 29; day++) {
          const file = `journal/2026-11-${String(day).padStart(2, '0')}.md`
          await fs.writeFile(file, `# ${day} November\n\nA day.\n`)
          pane.tabs.open(file, { newTab: true })
        }
        // (Only the model: a tab's editor is made when it is first shown.)
        pane.tabs.activate(pane.tabs.tabs()[0].id)
        await new Promise((resolve) => setTimeout(resolve, 600))
      })
      // The same state as the other pictures: the first tab edited (its
      // dot), the caret at the note's end and out of its first heading,
      // the note at its top, the pointer off the list. The shown tab's
      // row is in view; the list's foot fades where it goes on.
      await edited(page)
      await settle(page, 500)
      await shoot(page, `4-tabs-side-${theme}-thirty`, await corner(page, 640, 560))
      await page.close()
    }

    // ── A split: each pane lists its own tabs ──
    if (wanted('4-tabs-side-light-split')) {
      const page = await open(1800, 620, 'light', 'side')
      await scene(page)
      await page.evaluate(async () => {
        const pane = window.workspace.split('row')
        window.workspace.open('embeds.md', { pane })
        await new Promise((resolve) => setTimeout(resolve, 600))
        window.workspace.open('home/notes.md', { pane, newTab: true })
      })
      await page.waitForTimeout(1500)
      await settle(page)
      await shoot(page, '4-tabs-side-light-split')
      await page.close()
    }

    // ── The side panel hidden: the strip is back in the bar ──
    for (const theme of ['light', 'dark']) {
      if (!wanted(`4-tabs-side-${theme}-hidden`)) continue
      const page = await open(1400, 620, theme, 'side')
      await scene(page)
      await page.locator(TOGGLE).first().click()
      await settle(page, 500)
      await shoot(page, `4-tabs-side-${theme}-hidden`, await corner(page, 1000, 300))
      await page.close()
    }

    // ── Narrow panes: the strip at rest, the list in the drawer ──
    for (const [theme, width, label] of [['light', 700, 'narrow'], ['dark', 700, 'narrow'], ['light', 480, '480']]) {
      if (!wanted(`4-tabs-side-${theme}-${label}`)) continue
      const page = await open(width, 620, theme)
      await page.evaluate(() => window.editor.storage.settings.set('layout.tabs', 'side'))
      await scene(page)
      await page.mouse.move(width - 60, 400)
      await page.waitForTimeout(400)
      await shoot(page, `4-tabs-side-${theme}-${label}-rest`, await corner(page, width + 16, 300))
      await page.locator(TOGGLE).first().click()
      await page.waitForTimeout(500)
      await page.mouse.move(width - 60, 400)
      await shoot(page, `4-tabs-side-${theme}-${label}-drawer`, await corner(page, width + 16, 520))
      await page.keyboard.press('Escape')
      await page.close()
    }

    // ── The way in until the menu's row and the page's control are joined: the palette ──
    if (wanted('4-tabs-palette-light')) {
      const page = await open(1400, 620, 'light')
      await scene(page, { dirty: false })
      await page.locator('.ezco-mde-pane-bar:not([hidden]) .cm-toolbar-input').click()
      await page.keyboard.press('ControlOrMeta+a')
      await page.keyboard.type('>tabs in')
      await page.waitForTimeout(500)
      await shoot(page, '4-tabs-palette-light', await corner(page, 760, 300))
      await page.close()
    }
  }
} finally {
  await browser.close()
}
