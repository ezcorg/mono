#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// ==============================================================================
// Mission 11, item D: the editor's demo on one host, shot before and after
// ==============================================================================
//
//   CHROMIUM_BIN=/work/bin/pw-chromium node docs/agent-2026-11-13/shots-11/D-demo.mjs \
//       --base http://127.0.0.1:5184/ --suffix before|after --out <dir> \
//       [--icanhazd target/debug/icanhazd] [--theme light|dark] [--only <scene>]
//
// The maintainer: "We should have a demo that is able to connect to a
// locally running icanhaz tray from the browser". The pictures here are
// the page's side of that, against a real `icanhazd` this script starts
// (a scratch home, the echo model, never the real one; its consent set to
// approve, since a headless daemon has no tray to press: the tray's own
// prompts are `D-tray.mjs`'s). `--out` has no default.
//
// - `menu-this-browser` (before and after): the app's menu on the plain
//   URL. After: the host's line and the way to icanhaz under it.
// - after only, each light and dark, at 1400 and 700:
//   - `ask`: `?host=icanhaz`, the question before anything connects;
//   - `not-loopback`: `?host=icanhaz&ws=ws://example.com:7777`, refused;
//   - `not-known`: connected to a daemon whose host list does not hold
//     this page: no prompt was raised, and the page says where approval
//     is given and what it is worth;
//   - `on-icanhaz`: approved: the daemon's note in the page;
//   - `menu-on-icanhaz`: the host's line and its actions;
//   - `prose`: a prose action's answer, through the daemon's model;
//   - `settings-host`: the host's row under Settings, Advanced;
//   - `terminal`: terminals turned on in the menu, a terminal block on
//     the daemon's (jailed) shell;
//   - `daemon-gone`: the daemon stopped under the page: the line says so.
//
// Driven as a person drives it: the menu by its button, rows by a press,
// the note by the keyboard. The page is read only to wait.
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.join(here, '..', '..', '..')
const editorDir = path.join(repo, 'src', 'typescript', 'markdown-editor')
const { chromium } = createRequire(path.join(editorDir, 'package.json'))('playwright')

const args = process.argv.slice(2)
const opt = (name, fallback) => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : fallback
}
const base = opt('--base', null)
const suffix = opt('--suffix', null)
const out = opt('--out', null)
const icanhazd = opt('--icanhazd', path.join(repo, 'target', 'debug', 'icanhazd'))
const themes = opt('--theme', null) ? [opt('--theme')] : ['light', 'dark']
const only = opt('--only', null)
if (!base || !out || (suffix !== 'before' && suffix !== 'after')) {
  console.error('usage: D-demo.mjs --base <url> --suffix before|after --out <dir> [--icanhazd <binary>] [--theme light|dark] [--only <scene>]')
  process.exit(64)
}
fs.mkdirSync(out, { recursive: true })
const origin = new URL(base).origin

// ==============================================================================
// A daemon for the pictures
// ==============================================================================

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'd-demo-'))
const daemons = []

/** Start `icanhazd` in a home of its own, its host list holding `hosts`
 *  (a list that is not empty holds every origin to it, as a tray does),
 *  its root a folder with one note. Resolves to its WebSocket and the way
 *  to stop it. */
async function startDaemon(name, hosts) {
  const home = path.join(scratch, name)
  const root = path.join(home, 'root')
  fs.mkdirSync(root, { recursive: true })
  fs.writeFileSync(
    path.join(root, 'test.md'),
    '# Notes on the daemon\'s disk\n\nThe ferry leaves at nine and the harbour office opens an hour before. We should book the cabin early because the summer boats fill up quick.\n\n```terminal\n```\n',
  )
  fs.writeFileSync(path.join(home, 'hosts.json'), JSON.stringify(hosts))
  const env = {
    ...process.env,
    HOME: home,
    ICANHAZ_ROOT: root,
    ICANHAZ_DB: path.join(home, 'icanhaz.db'),
    ICANHAZ_DB_KEY: 'shots',
    ICANHAZ_PAIRINGS: path.join(home, 'pairings.json'),
    ICANHAZ_HOSTS: path.join(home, 'hosts.json'),
    ICANHAZ_WS_BIND: '127.0.0.1:0',
    ICANHAZ_WT_BIND: 'none',
    ICANHAZ_IROH: '0',
    ICANHAZ_ECHO: '1',
    ICANHAZ_CONSENT: 'auto',
  }
  // The echo model only: a key in the environment would configure a real one.
  delete env.ICANHAZ_ANTHROPIC_API_KEY
  delete env.ICANHAZ_DATA_DIR
  const child = spawn(icanhazd, [], { env, stdio: ['ignore', 'pipe', 'ignore'] })
  daemons.push(child)
  const ws = await new Promise((resolve, reject) => {
    let seen = ''
    const timer = setTimeout(() => reject(new Error(`icanhazd never said it was ready: ${seen}`)), 45_000)
    child.stdout.on('data', (chunk) => {
      seen += chunk.toString()
      const ready = /ICANHAZ_READY.*?(ws:\/\/[0-9.:]+)/.exec(seen)
      if (ready) {
        clearTimeout(timer)
        resolve(ready[1])
      }
    })
    child.once('exit', (code) => reject(new Error(`icanhazd exited (${code}): ${seen}`)))
  })
  // (A child killed by a signal has no exit code: both are "gone".)
  const gone = () => child.exitCode !== null || child.signalCode !== null
  return { ws, stop: () => new Promise((resolve) => (gone() ? resolve() : (child.once('exit', resolve), child.kill('SIGKILL')))) }
}

const browser = await chromium.launch(process.env.CHROMIUM_BIN ? { executablePath: process.env.CHROMIUM_BIN } : {})
const written = []

/** A fresh context on the demo at `query`. */
async function open(theme, width, query) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme })
  const page = await context.newPage()
  page.on('pageerror', (e) => console.error('page error:', e.message))
  await page.goto(base + query)
  return { context, page }
}
/** The editor made, its note read, the fonts in. */
async function settled(page, text) {
  await page.waitForFunction((want) => window.editor?.storage?.markdown?.getMarkdown?.()?.includes(want), text, { timeout: 60_000 })
  await page.evaluate(() => document.fonts.ready)
  await page.waitForTimeout(600)
}
async function shot(page, name, theme, width, clip) {
  const file = path.join(out, `D-demo-${name}-${theme}-${width}-${suffix}.png`)
  await page.screenshot({ path: file, ...(clip ? { clip } : {}) })
  written.push(file)
}
const wanted = (scene) => !only || only === scene
/** The app's menu, opened by its button; its box, for a clip. */
async function openMenu(page) {
  await page.locator('.ezco-mde-app-menu-button').first().click()
  const menu = page.locator('.ezco-mde-app-menu')
  await menu.waitFor()
  await page.waitForTimeout(250)
  return menu
}
/** A clip around `locator`, with room for its shadow. */
async function around(page, locator, pad = 24) {
  const box = await locator.boundingBox()
  const view = page.viewportSize()
  const x = Math.max(0, box.x - pad)
  const y = Math.max(0, box.y - pad)
  return { x, y, width: Math.min(view.width - x, box.width + 2 * pad), height: Math.min(view.height - y, box.height + 2 * pad) }
}
/** Press the button named `label` on the screen shown while there is no host. */
const press = (page, label) => page.locator('.ezco-host-screen button', { hasText: label }).click()

try {
  for (const theme of themes) {
    // ---- The plain URL: this browser, before and after.
    if (wanted('menu-this-browser')) {
      for (const width of suffix === 'before' ? [1400] : [1400, 700]) {
        const { context, page } = await open(theme, width, '')
        await settled(page, 'travels with the file')
        const menu = await openMenu(page)
        await shot(page, 'menu-this-browser', theme, width, await around(page, menu))
        await context.close()
      }
    }
    if (suffix === 'before') continue

    for (const width of [1400, 700]) {
      // ---- The question, before anything connects.
      if (wanted('ask')) {
        const { context, page } = await open(theme, width, '?host=icanhaz')
        await page.locator('.ezco-host-screen').waitFor()
        await shot(page, 'ask', theme, width)
        await context.close()
      }
      if (wanted('not-loopback')) {
        const { context, page } = await open(theme, width, '?host=icanhaz&ws=ws://example.com:7777')
        await page.locator('.ezco-host-screen').waitFor()
        await shot(page, 'not-loopback', theme, width)
        await context.close()
      }
      // ---- A daemon that has not met this page: no prompt, and the
      // page says where approval is given.
      if (wanted('not-known')) {
        const daemon = await startDaemon(`strange-${theme}-${width}`, ['http://another.example'])
        const { context, page } = await open(theme, width, `?host=icanhaz&ws=${daemon.ws}`)
        await press(page, 'Connect to icanhaz')
        await page.locator('.ezco-host-screen', { hasText: 'under Hosts' }).waitFor({ timeout: 30_000 })
        await shot(page, 'not-known', theme, width)
        await context.close()
        await daemon.stop()
      }
    }

    // ---- Approved: the daemon's files in the page.
    const daemon = await startDaemon(`known-${theme}`, [origin])
    const { context, page } = await open(theme, 1400, `?host=icanhaz&ws=${daemon.ws}`)
    await press(page, 'Connect to icanhaz')
    await settled(page, 'on the daemon')
    if (wanted('on-icanhaz')) await shot(page, 'on-icanhaz', theme, 1400)
    if (wanted('menu-on-icanhaz')) {
      const menu = await openMenu(page)
      await shot(page, 'menu-on-icanhaz', theme, 1400, await around(page, menu))
      await page.keyboard.press('Escape')
    }
    // ---- A prose action: select the paragraph, the selection menu's
    // "Summarize"; the echo model answers with what it was asked.
    if (wanted('prose')) {
      await page.locator('.ezco-mde .ProseMirror p').first().click({ clickCount: 3 })
      // The selection's button (one per editor; the shown one is this note's).
      const button = page.locator('.ezco-mde-selection-menu-btn').filter({ visible: true }).first()
      await button.waitFor()
      await button.click()
      await page.getByRole('menuitem', { name: 'Summarize' }).click()
      await page.locator('.ezco-mde-ai', { hasText: 'Summarize this' }).waitFor({ timeout: 30_000 })
      await page.waitForTimeout(500)
      await shot(page, 'prose', theme, 1400)
      await page.getByRole('button', { name: 'Discard' }).click()
    }
    // ---- The host's row on the settings page.
    if (wanted('settings-host')) {
      await page.evaluate(() => window.editor.commands.openSettings('advanced'))
      const row = page.locator('.ezco-mde-settings-host')
      await row.waitFor()
      await row.scrollIntoViewIfNeeded()
      await page.waitForTimeout(300)
      await shot(page, 'settings-host', theme, 1400)
    }
    // ---- Terminals, turned on in the host's menu: a jailed shell.
    if (wanted('terminal')) {
      const menu = await openMenu(page)
      await menu.getByRole('menuitem', { name: /Turn terminals on/ }).click()
      await settled(page, 'on the daemon')
      const terminal = page.locator('.ezco-mde .xterm').first()
      await terminal.waitFor({ timeout: 30_000 })
      await terminal.click()
      await page.keyboard.type('echo through-icanhaz')
      await page.keyboard.press('Enter')
      await page.waitForTimeout(1500)
      await terminal.scrollIntoViewIfNeeded()
      await shot(page, 'terminal', theme, 1400)
    }
    // ---- The daemon stops under the page: said, and nothing steps in.
    if (wanted('daemon-gone')) {
      await daemon.stop()
      await page.locator('.ezco-mde .ProseMirror p').first().click()
      await page.keyboard.type('More. ')
      await page.waitForTimeout(3500)
      const menu = await openMenu(page)
      await shot(page, 'daemon-gone', theme, 1400)
      void menu
    }
    await context.close()
    await daemon.stop()
  }
} finally {
  await browser.close()
  for (const child of daemons) if (child.exitCode === null) child.kill('SIGKILL')
  fs.rmSync(scratch, { recursive: true, force: true })
}
console.log(written.join('\n'))
