#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// What the editor does per scrolled frame, in Chromium (m8 D3,
// docs/scrolling.md): the markdown editor's demo (`?tabs`, eznote's layout)
// on a long note (twenty code fences, images, lists, a table), scrolled
// 3,000px by real wheel events, measured by the DevTools protocol:
//
// - every `scroll`, `wheel`, `touchmove` listener on the pane's scroller,
//   the window and the document, and whether it is passive;
// - over the scroll: frames (rAF deltas), layouts and style recalcs
//   (Performance metrics), forced layouts (a trace's `Layout` events with
//   a script's stack: read in a handler, not by the frame), paints, long
//   tasks.
//
//   node scripts/scroll-chromium.mjs [demo url] [--json]
//
// Needs the demo served (`pnpm --dir src/typescript/markdown-editor dev`)
// and Playwright's Chromium (`CHROMIUM_BIN` names another).
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const editor = path.resolve(here, '../../../typescript/markdown-editor')
const { chromium } = createRequire(path.join(editor, 'package.json'))('playwright')
const url = process.argv.find((a) => a.startsWith('http')) ?? 'http://127.0.0.1:5173/'

/** A long note: twenty fences, an image every few sections, lists, a table. */
function longNote() {
  const parts = ['# A long note\n']
  for (let i = 1; i <= 20; i++) {
    parts.push(`## Section ${i}\n`)
    parts.push(`${'A paragraph of prose that wraps over a line or two, with **bold**, *italic* and a [[link]]. '.repeat(3)}\n`)
    parts.push(`- an item\n- another item\n  - nested\n`)
    parts.push('```ts\n' + `export function f${i}(x: number): number {\n  const y = x * ${i}\n  return y + 1\n}\n` + '```\n')
    if (i % 4 === 0) parts.push(`![an image](https://picsum.photos/seed/${i}/600/240)\n`)
    if (i % 5 === 0) parts.push('| a | b |\n| - | - |\n| 1 | 2 |\n| 3 | 4 |\n')
  }
  return parts.join('\n')
}

const browser = await chromium.launch(process.env.CHROMIUM_BIN ? { executablePath: process.env.CHROMIUM_BIN } : {})
const results = {}
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } })
  await page.goto(`${url.replace(/\/?$/, '/')}?tabs&nocomments`, { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => !!window.editor && document.querySelector('.ezco-mde-body'))
  await page.waitForFunction(() => window.editor.getText().length > 0, null, { timeout: 20000 })
  await page.evaluate(async (md) => {
    const fs = window.editor.storage.persistence.options.fs
    await fs.writeFile('long-note.md', md)
    await window.editor.storage.persistence.loadFile('long-note.md')
  }, longNote())
  await page.waitForFunction(() => document.querySelectorAll('.ezco-mde-pane-body:not([hidden]) .cm-editor[data-fence]').length >= 20, null, { timeout: 30000 })
  await page.waitForTimeout(1500)

  const cdp = await page.context().newCDPSession(page)
  await cdp.send('DOM.enable')
  await cdp.send('DOMDebugger.enable').catch(() => {})
  // Listeners where a scroll is heard.
  const listeners = {}
  for (const [name, expr] of [
    ['window', 'window'],
    ['document', 'document'],
    ['the pane scroller', "document.querySelector('.ezco-mde-pane-body:not([hidden])')"],
  ]) {
    const { result } = await cdp.send('Runtime.evaluate', { expression: expr })
    const { listeners: found } = await cdp.send('DOMDebugger.getEventListeners', { objectId: result.objectId })
    listeners[name] = found
      .filter((l) => ['scroll', 'wheel', 'mousewheel', 'touchmove', 'touchstart'].includes(l.type))
      .map((l) => ({ type: l.type, passive: l.passive, capture: l.useCapture, at: `${l.scriptId}:${l.lineNumber}` }))
  }
  // Their sources, by script URL.
  const scripts = new Map()
  cdp.on('Debugger.scriptParsed', (s) => scripts.set(s.scriptId, s.url))
  await cdp.send('Debugger.enable')
  for (const list of Object.values(listeners)) for (const l of list) {
    const [id, line] = l.at.split(':')
    l.at = `${(scripts.get(id) ?? id).replace(/^.*\/(src|dist)\//, '$1/').replace(/\?.*$/, '')}:${Number(line) + 1}`
  }
  await cdp.send('Debugger.disable')
  results.listeners = listeners

  // The scroll: 30 real wheel events of 100px over the note, one a frame.
  const body = await page.locator('.ezco-mde-pane-body:not([hidden])').boundingBox()
  await page.mouse.move(body.x + body.width / 2, body.y + body.height / 2)
  await cdp.send('Performance.enable')
  const before = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]))
  await page.evaluate(() => {
    window.__frames = []
    window.__long = 0
    let last = performance.now()
    const tick = (t) => {
      window.__frames.push(t - last)
      last = t
      if (window.__frames.length < 400) window.__raf = requestAnimationFrame(tick)
    }
    window.__raf = requestAnimationFrame(tick)
    try {
      new PerformanceObserver((list) => (window.__long += list.getEntries().length)).observe({ type: 'longtask', buffered: false })
    } catch {}
  })
  const events = []
  cdp.on('Tracing.dataCollected', (e) => events.push(...e.value))
  const traced = new Promise((resolve) => cdp.once('Tracing.tracingComplete', resolve))
  await cdp.send('Tracing.start', { categories: 'devtools.timeline,disabled-by-default-devtools.timeline', transferMode: 'ReportEvents' })
  for (let i = 0; i < 30; i++) {
    await page.mouse.wheel(0, 100)
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r())))
  }
  await page.evaluate(() => new Promise((r) => setTimeout(r, 300)))
  await cdp.send('Tracing.end')
  await traced
  const after = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]))
  const page_ = await page.evaluate(() => {
    cancelAnimationFrame(window.__raf)
    const f = window.__frames.slice(1).sort((a, b) => a - b)
    return {
      scrolled: document.querySelector('.ezco-mde-pane-body:not([hidden])').scrollTop,
      frames: f.length,
      median: f[Math.floor(f.length / 2)],
      p95: f[Math.floor(f.length * 0.95)],
      long: window.__long,
    }
  })
  const delta = (k) => +(after[k] - before[k]).toFixed(3)
  // Forced layouts: a `Layout` begun inside script (it carries a stack).
  const layouts = events.filter((e) => e.name === 'Layout' && e.ph === 'X' || (e.name === 'Layout' && e.ph === 'B'))
  const forced = layouts.filter((e) => e.args?.beginData?.stackTrace?.length)
  const where = {}
  for (const e of forced) {
    const top = e.args.beginData.stackTrace[0]
    const key = `${top.functionName || '(anonymous)'} ${String(top.url).replace(/^.*\/(src|dist)\//, '$1/').replace(/\?.*$/, '')}:${top.lineNumber}`
    where[key] = (where[key] ?? 0) + 1
  }
  const paints = events.filter((e) => e.name === 'Paint')
  const handlers = events.filter((e) => e.name === 'EventDispatch' && ['scroll', 'wheel'].includes(e.args?.data?.type))
  results.scroll = {
    ...page_,
    layouts: delta('LayoutCount'),
    styleRecalcs: delta('RecalcStyleCount'),
    layoutMs: +(delta('LayoutDuration') * 1000).toFixed(1),
    styleMs: +(delta('RecalcStyleDuration') * 1000).toFixed(1),
    scriptMs: +(delta('ScriptDuration') * 1000).toFixed(1),
    forcedLayouts: forced.length,
    forcedAt: where,
    paints: paints.length,
    scrollAndWheelDispatches: handlers.length,
    scrollAndWheelMs: +(handlers.reduce((n, e) => n + (e.dur ?? 0), 0) / 1000).toFixed(1),
  }
  // What paints: sticky and fixed layers, masks, filters, shadows in view.
  results.paint = await page.evaluate(() => {
    const out = { sticky: 0, fixed: 0, mask: 0, backdrop: 0, willChange: 0, bigShadow: 0 }
    for (const el of document.querySelectorAll('body *')) {
      const cs = getComputedStyle(el)
      if (cs.position === 'sticky') out.sticky++
      if (cs.position === 'fixed') out.fixed++
      if (cs.maskImage && cs.maskImage !== 'none') out.mask++
      if (cs.backdropFilter && cs.backdropFilter !== 'none') out.backdrop++
      if (cs.willChange && cs.willChange !== 'auto') out.willChange++
      if (cs.boxShadow && cs.boxShadow !== 'none' && /\d{2,}px/.test(cs.boxShadow)) out.bigShadow++
    }
    return out
  })
} finally {
  await browser.close()
}
if (process.argv.includes('--json')) console.log(JSON.stringify(results, null, 2))
else {
  for (const [where, list] of Object.entries(results.listeners)) {
    console.log(`${where}: ${list.length ? list.map((l) => `${l.type}${l.passive ? ' (passive)' : ' (NOT passive)'}${l.capture ? ' capture' : ''} ${l.at}`).join('; ') : 'none'}`)
  }
  const s = results.scroll
  console.log(`scrolled ${s.scrolled}px in ${s.frames} frames: median ${s.median?.toFixed(1)} ms, p95 ${s.p95?.toFixed(1)} ms, long tasks ${s.long}`)
  console.log(`layouts ${s.layouts} (${s.layoutMs} ms), forced in script ${s.forcedLayouts}, style recalcs ${s.styleRecalcs} (${s.styleMs} ms), script ${s.scriptMs} ms, paints ${s.paints}`)
  console.log(`scroll/wheel dispatches ${s.scrollAndWheelDispatches} (${s.scrollAndWheelMs} ms)`)
  for (const [at, n] of Object.entries(s.forcedAt).sort((a, b) => b[1] - a[1])) console.log(`  forced: ${n} × ${at}`)
  console.log(`painting layers in the page: ${JSON.stringify(results.paint)}`)
}
