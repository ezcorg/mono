#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// ==============================================================================
// Mission 11, item D: the editor's demo meeting the real tray
// ==============================================================================
//
//   CHROMIUM_BIN=/work/bin/pw-chromium node docs/agent-2026-11-13/shots-11/D-demo-tray.mjs \
//       --base http://127.0.0.1:5184/ --tray <tray binary> --out <dir> --display :N
//
// The maintainer: "We should have a demo that is able to connect to a
// locally running icanhaz tray from the browser". Here the page (headless
// Chromium) and the real tray (on an X display, driven with xdotool,
// captured with `import`) go through it as a person would:
//
// 1. `page-not-known`: the page asked; the tray raised no prompt (it does
//    not know the page's address) and the page says where approval is
//    given. `tray-host-seen`: the address under Hosts, seen and not
//    approved.
// 2. `tray-host-approved`: approved there. The page asks again:
//    `tray-page-files-prompt`, the tray's question for the files.
// 3. `page-on-tray`: approved: the tray's files in the page.
// 4. `tray-page-model-prompt` and `page-prose`: a prose action asks for
//    the model, with its budget on the card; the answer in the page.
// 5. `tray-page-grants`: what the page's address holds, as the tray
//    lists it.
//
// The tray's model is the echo one. `--tray` is a build with its frontend
// embedded. `--out` has no default. There is no "before": the demo did
// not connect before this item.
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { execFileSync, spawn } from 'node:child_process'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import net from 'node:net'

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.join(here, '..', '..', '..')
const { chromium } = createRequire(path.join(repo, 'src', 'typescript', 'markdown-editor', 'package.json'))('playwright')

const args = process.argv.slice(2)
const opt = (name, fallback) => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : fallback
}
const base = opt('--base', null)
const tray = opt('--tray', null)
const out = opt('--out', null)
const display = opt('--display', process.env.DISPLAY)
if (!base || !tray || !out || !display) {
  console.error('usage: D-demo-tray.mjs --base <url> --tray <binary> --out <dir> --display :N')
  process.exit(64)
}
fs.mkdirSync(out, { recursive: true })
const origin = new URL(base).origin
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// ==============================================================================
// The tray, on the display
// ==============================================================================

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'd-demo-tray-'))
const root = path.join(scratch, 'root')
fs.mkdirSync(root, { recursive: true })
fs.writeFileSync(
  path.join(root, 'test.md'),
  '# Notes on the tray\'s disk\n\nThe ferry leaves at nine and the harbour office opens an hour before. We should book the cabin early because the summer boats fill up quick.\n',
)
const freePort = () =>
  new Promise((resolve) => {
    const server = net.createServer()
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
const wsPort = await freePort()
const x = { env: { ...process.env, DISPLAY: display } }
const sh = (command, argv) => execFileSync(command, argv, { ...x, encoding: 'utf8' })
const mesa = process.env.__EGL_VENDOR_LIBRARY_FILENAMES ?? sh('bash', ['-c', "find /run/opengl-driver/share/glvnd/egl_vendor.d /usr/share/glvnd/egl_vendor.d /nix/store -maxdepth 6 -name 50_mesa.json 2>/dev/null | head -n1"]).trim()
const env = {
  ...process.env,
  DISPLAY: display,
  ICANHAZ_DATA_DIR: path.join(scratch, 'data'),
  ICANHAZ_ROOT: root,
  ICANHAZ_ECHO: '1',
  ICANHAZ_WS_BIND: `127.0.0.1:${wsPort}`,
  ICANHAZ_WT_BIND: `127.0.0.1:${await freePort()}`,
  ICANHAZ_IROH: '0',
  ICANHAZ_DB_KEY: 'shots',
  WEBKIT_DISABLE_DMABUF_RENDERER: '1',
  WEBKIT_DISABLE_COMPOSITING_MODE: '1',
  LIBGL_ALWAYS_SOFTWARE: '1',
  ...(mesa ? { __EGL_VENDOR_LIBRARY_FILENAMES: mesa } : {}),
}
// The echo model only.
delete env.ICANHAZ_ANTHROPIC_API_KEY
fs.mkdirSync(env.ICANHAZ_DATA_DIR, { recursive: true })
const trayProcess = spawn(tray, [], { env, stdio: 'ignore' })
for (let i = 0; i < 150 && !fs.existsSync(path.join(env.ICANHAZ_DATA_DIR, 'icanhazd.sock')); i++) await sleep(200)
await sleep(4000)

/** The tray's window is 520 by 640 at the display's corner. */
const click = async (px, py, wait = 1200) => {
  sh('xdotool', ['mousemove', String(px), String(py), 'click', '1'])
  await sleep(wait)
}
const shotTray = (name) => sh('import', ['-window', 'root', '-crop', '520x640+0+0', '+repage', path.join(out, `D-demo-${name}.png`)])
/** The centre of the lowest block of `colour` at least `wide` pixels wide
 *  and `tall` tall in the tray's window: a button, not a tick or a tab's
 *  underline of the same colour. */
function blockOf(colour, wide = 40, tall = 20) {
  const pixels = sh('bash', ['-c', `import -window root -crop 520x640+0+0 +repage -depth 8 txt:- | grep -i '${colour}' || true`])
  const rows = new Map()
  for (const line of pixels.split('\n')) {
    const at = /^(\d+),(\d+):/.exec(line)
    if (!at) continue
    const row = rows.get(+at[2]) ?? { n: 0, lo: Infinity, hi: -Infinity }
    row.n++
    row.lo = Math.min(row.lo, +at[1])
    row.hi = Math.max(row.hi, +at[1])
    rows.set(+at[2], row)
  }
  let found = null
  let start = null
  for (let y = 0; y <= 640; y++) {
    const full = (rows.get(y)?.n ?? 0) >= wide
    if (full && start === null) start = y
    if (!full && start !== null) {
      if (y - start >= tall) {
        const mid = Math.floor((start + y - 1) / 2)
        found = { x: Math.floor((rows.get(mid).lo + rows.get(mid).hi) / 2), y: mid }
      }
      start = null
    }
  }
  return found
}
/** Press the tray's lowest "Approve" (its green), once it is there. */
async function approve(wait = 2500) {
  for (let i = 0; i < 40; i++) {
    const at = blockOf('#3FB950')
    if (at) return click(at.x, at.y, wait)
    await sleep(500)
  }
  throw new Error('the tray showed no question to approve')
}
/** The tray's tabs, at their home (no card pending). */
const tab = (name) => click({ grants: 172, hosts: 302 }[name], 82, 1500)

// ==============================================================================
// The page
// ==============================================================================

const browser = await chromium.launch(process.env.CHROMIUM_BIN ? { executablePath: process.env.CHROMIUM_BIN } : {})
const written = []
try {
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, colorScheme: 'light' })
  const page = await context.newPage()
  page.on('pageerror', (e) => console.error('page error:', e.message))
  const shotPage = async (name) => {
    const file = path.join(out, `D-demo-${name}.png`)
    await page.screenshot({ path: file })
    written.push(file)
  }
  const press = (label) => page.locator('.ezco-host-screen button', { hasText: label }).click()

  // ---- 1. The page asks; the tray does not know it.
  await page.goto(`${base}?host=icanhaz&ws=ws://127.0.0.1:${wsPort}`)
  await press('Connect to icanhaz')
  await page.locator('.ezco-host-screen', { hasText: 'under Hosts' }).waitFor({ timeout: 30_000 })
  await shotPage('page-not-known')
  await tab('hosts')
  shotTray('tray-host-seen')

  // ---- 2. Approved under Hosts: the first small button of the list of
  // those seen ("approve", at the row's end).
  await click(450, 218, 1500)
  shotTray('tray-host-approved')
  await press('Ask again')
  await sleep(2500)
  shotTray('tray-page-files-prompt')
  await approve(3000)

  // ---- 3. The tray's files in the page.
  await page.waitForFunction(() => window.editor?.storage?.markdown?.getMarkdown?.()?.includes("on the tray"), null, { timeout: 60_000 })
  await page.evaluate(() => document.fonts.ready)
  await sleep(800)
  await shotPage('page-on-tray')

  // ---- 4. A prose action: the model, asked with its budget.
  await page.locator('.ezco-mde .ProseMirror p').first().click({ clickCount: 3 })
  const button = page.locator('.ezco-mde-selection-menu-btn').filter({ visible: true }).first()
  await button.waitFor()
  await button.click()
  await page.getByRole('menuitem', { name: 'Summarize' }).click()
  await sleep(2500)
  shotTray('tray-page-model-prompt')
  await approve(3000)
  await page.locator('.ezco-mde-ai', { hasText: 'Summarize this' }).waitFor({ timeout: 30_000 })
  await sleep(500)
  await shotPage('page-prose')

  // ---- 5. What the page's address holds.
  await tab('grants')
  shotTray('tray-page-grants')
  await context.close()
} finally {
  await browser.close()
  trayProcess.kill()
  fs.rmSync(scratch, { recursive: true, force: true })
}
console.log(`${origin}\n${written.join('\n')}`)
