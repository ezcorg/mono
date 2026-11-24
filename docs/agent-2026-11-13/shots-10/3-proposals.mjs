#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Mission 10, item 3: where the control that hides the side panel could
// stand. Today's control, and three candidate placements, each shot in
// the running demo (`?tabs`, the workspace as eznote has it).
//
// The candidates are not built in the product: this script puts each
// candidate's control into the real page (a button and a few CSS rules
// added to the live DOM) and wires it to the editor's own `toggleRail`,
// so what is shot is the real app with the control where it would stand.
// The one picked (A) was then built; `3-sidepanel.mjs` shoots that.
//
//   node 3-proposals.mjs [--base http://127.0.0.1:5173] [--out /work/handoff/shots-10]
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

// One sidebar glyph for every candidate: a 16px box, 1.5px strokes.
const SIDEBAR = (filled) => `<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2.25" fill="none" stroke="currentColor" stroke-width="1.5"/>${filled ? '<path d="M2.5 3.5h3.5v9H2.5z" fill="currentColor" opacity=".28"/>' : ''}<path d="M6 3v10" stroke="currentColor" stroke-width="1.5"/></svg>`
const CHEVRON = (dir) => `<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" style="transform:rotate(${dir === 'left' ? 0 : 180}deg)"><path fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" d="M10 3.5 5.5 8l4.5 4.5"/></svg>`

/** The candidates: each a function run in the page with `hidden` (whether
 *  the panel is put away) that adds its control. */
const CANDIDATES = {
  // A: a sidebar button at the start of the tab bar, before the first tab
  // (after a Mac's lights), there whether the panel is shown or not.
  A: { label: 'at the start of the tab bar', inject: ({ hidden, SIDEBAR }) => {
    const head = document.querySelector('.ezco-mde-pane-head')
    const root = document.querySelector('.ezco-mde-workspace')
    root.style.setProperty('--ezco-mde-head-inset-start', '104px')
    const b = document.createElement('button')
    b.className = 'p3-a'
    b.innerHTML = SIDEBAR
    b.title = hidden ? 'Show the side panel (⌥⌘B)' : 'Hide the side panel (⌥⌘B)'
    head.style.position = 'relative'
    head.appendChild(b)
  }, css: `
    .p3-a { position: absolute; left: 72px; bottom: 4px; width: 28px; height: 22px; display: inline-flex; align-items: center; justify-content: center; padding: 0; border: 0; border-radius: 6px; background: transparent; color: var(--ezco-mde-context-menu-item-color-muted); cursor: pointer; }
    .p3-a:hover, .p3-a.is-hover { background: var(--ezco-mde-context-menu-item-bg-hover); color: var(--ezco-mde-fg); }
  ` },
  // B: a quiet row at the panel's foot; put away, a small tab in the
  // pane's bottom corner.
  B: { label: 'at the panel’s foot', inject: ({ hidden, CHEVRON_L, CHEVRON_R }) => {
    const rail = document.querySelector('.ezco-mde-rail')
    const b = document.createElement('button')
    b.className = hidden ? 'p3-b is-hidden' : 'p3-b'
    b.innerHTML = hidden ? CHEVRON_R : `${CHEVRON_L}<span>Hide side panel</span>`
    if (hidden) document.querySelector('.ezco-mde-pane').appendChild(b)
    else {
      const body = rail.closest('.ezco-mde-pane-body')
      const r = rail.getBoundingClientRect()
      const p = body.getBoundingClientRect()
      b.style.left = `${r.left - p.left + 8}px`
      b.style.width = `${r.width - 16}px`
      document.querySelector('.ezco-mde-pane').appendChild(b)
    }
  }, css: `
    .ezco-mde-pane { position: relative; }
    .p3-b { position: absolute; bottom: 8px; height: 28px; display: inline-flex; align-items: center; gap: 6px; padding: 0 8px; border: 0; border-radius: 6px; background: var(--ezco-mde-context-menu-bg); box-shadow: 0 -10px 10px 6px var(--ezco-mde-context-menu-bg); color: var(--ezco-mde-context-menu-item-color-muted); font: 13px var(--ezco-mde-chrome-font); cursor: pointer; z-index: 7; }
    .p3-b:hover, .p3-b.is-hover { background: var(--ezco-mde-context-menu-item-bg-hover); color: var(--ezco-mde-fg); }
    .p3-b.is-hidden { box-shadow: none; left: 8px; width: 28px; justify-content: center; padding: 0; border: 1px solid var(--ezco-mde-context-menu-border); background: var(--ezco-mde-context-menu-bg); }
  ` },
  // C: the panel's own edge is the control: a handle on the line between
  // the panel and the note, shown as the pointer nears it; put away, the
  // same handle at the pane's edge.
  C: { label: 'on the panel’s edge', inject: ({ hidden, CHEVRON_L, CHEVRON_R }) => {
    const rail = document.querySelector('.ezco-mde-rail')
    const pane = document.querySelector('.ezco-mde-pane')
    const p = pane.getBoundingClientRect()
    const b = document.createElement('button')
    b.className = 'p3-c is-hover'
    b.innerHTML = `<span>${hidden ? CHEVRON_R : CHEVRON_L}</span>`
    const x = hidden ? 0 : rail.getBoundingClientRect().right - p.left + 6
    b.style.left = `${x}px`
    pane.appendChild(b)
  }, css: `
    .ezco-mde-pane { position: relative; }
    .p3-c { position: absolute; top: 35px; bottom: 0; width: 12px; padding: 0; border: 0; background: transparent; cursor: pointer; z-index: 7; display: flex; align-items: center; justify-content: center; }
    .p3-c::before { content: ''; position: absolute; top: 0; bottom: 0; left: 5px; width: 2px; background: var(--ezco-mde-accent); opacity: 0; }
    .p3-c.is-hover::before { opacity: .55; }
    .p3-c > span { position: relative; width: 16px; height: 36px; flex: none; display: inline-flex; align-items: center; justify-content: center; border-radius: 8px; border: 1px solid var(--ezco-mde-context-menu-border); background: var(--ezco-mde-context-menu-bg); color: var(--ezco-mde-fg); box-shadow: var(--ezco-mde-chrome-shadow); opacity: 0; }
    .p3-c.is-hover > span { opacity: 1; }
  ` },
}

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_BIN ?? '/work/bin/pw-chromium' })
try {
  const open = async (width, height, theme) => {
    const page = await browser.newPage({ viewport: { width, height }, colorScheme: theme })
    await page.goto(`${base}/?tabs`, { waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() => !!window.editor && window.editor.getText().length > 0, null, { timeout: 20000 })
    await page.waitForTimeout(700)
    if (theme === 'dark') await page.evaluate(() => { document.documentElement.setAttribute('data-theme', 'dark'); window.editor.commands.setCodeblockTheme({ dark: true }) })
    // The demo's page header out of the picture: the window is the subject.
    await page.addStyleTag({ content: '.dev-header, .dev-output { display: none !important } .dev-page { padding-top: 12px !important }' })
    return page
  }
  const clip = async (page, name, width) => {
    const box = await page.locator('.mac-window').first().boundingBox()
    await page.screenshot({ path: path.join(out, name), clip: { x: Math.max(0, box.x - 8), y: Math.max(0, box.y - 8), width: Math.min(width, box.width + 16), height: Math.min(480, box.height + 16) } })
    console.log(name)
  }

  // Today: the chevron in the panel's top corner, there only while the
  // pointer is over the panel; put away, a chevron at the note's edge.
  for (const theme of ['light', 'dark']) {
    const page = await open(1400, 500, theme)
    await page.mouse.move(180, 300)
    await page.waitForTimeout(300)
    await clip(page, `3-sidepanel-${theme}-shown-hover-before.png`, 780)
    await page.keyboard.press('Control+Alt+b')
    await page.mouse.move(700, 300)
    await page.waitForTimeout(300)
    await clip(page, `3-sidepanel-${theme}-hidden-before.png`, 780)
    await page.close()
  }
  {
    const page = await open(700, 500, "light")
    await clip(page, '3-sidepanel-light-narrow-rest-before.png', 716)
    await page.close()
  }

  for (const [id, candidate] of Object.entries(CANDIDATES)) {
    for (const [theme, width, hidden] of [['light', 1400, false], ['light', 1400, true], ['dark', 1400, false], ['light', 700, true]]) {
      const page = await open(width, 500, theme)
      // Today's chevron out; the candidate's control in.
      await page.addStyleTag({ content: `.ezco-mde-rail-toggle { display: none !important } ${candidate.css}` })
      if (hidden && width >= 720) await page.evaluate(() => window.editor.commands.toggleRail())
      await page.waitForTimeout(200)
      await page.evaluate(([src, args]) => new Function('args', `(${src})(args)`)(args), [candidate.inject.toString(), { hidden, SIDEBAR: SIDEBAR(!hidden), CHEVRON_L: CHEVRON('left'), CHEVRON_R: CHEVRON('right') }])
      await page.mouse.move(700, 300)
      await page.waitForTimeout(250)
      await clip(page, `3-proposal-${id}-${theme}${width < 1000 ? '-narrow' : ''}-${hidden ? 'hidden' : 'shown'}.png`, width < 1000 ? 716 : 780)
      await page.close()
    }
  }
} finally {
  await browser.close()
}
