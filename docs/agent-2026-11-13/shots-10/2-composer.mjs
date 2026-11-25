#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// ==============================================================================
// Mission 10, item 2: the comment composers, shot before and after
// ==============================================================================
//
//   CHROMIUM_BIN=/work/bin/pw-chromium node docs/agent-2026-11-13/shots-10/2-composer.mjs \
//       --base http://127.0.0.1:5174/ --suffix before|after \
//       [--out /work/handoff/shots-10] [--theme light|dark] [--only <scene>] [--scale 2]
//
// One command retakes every picture of the item: the composer for a new
// comment (empty, a short text, three lines, its button pointed at and
// holding the keyboard's focus, narrow), the reply field of a thread
// (resting, written in), a comment being edited, the same composers in
// the panel and within the note (`comments.inline`), and one whole window
// for context. With `--suffix after` also the note right after Backspace
// in an empty composer (closed, no tag): the tree before has no such key.
//
// The demo is driven as a person drives it: the words are selected by a
// drag of the pointer, the composer opened by its key, the text typed, the
// button reached by Tab and pointed at by the mouse. Only two things are
// set from the page, both setup and not the thing shot: the theme's
// `data-theme` goes through the demo's own switch (a click), and
// `comments.inline` through the editor's settings (it has no control in
// the demo's chrome short of typing in the settings file).
//
// Every scene starts in a fresh browser context, so no draft kept by one
// (drafts live in localStorage) shows in the next.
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
// `--scale 2`: the same pictures at two device pixels a pixel (the marks'
// strokes are checked at both).
const scale = Number(opt('--scale', '1'))
if (suffix !== 'before' && suffix !== 'after') throw new Error('--suffix before|after')
fs.mkdirSync(out, { recursive: true })

const browser = await chromium.launch(process.env.CHROMIUM_BIN ? { executablePath: process.env.CHROMIUM_BIN } : {})
const written = []

// ── The page ────────────────────────────────────────────────────────────────

/** A fresh context on the demo at `width`, in `theme`, the note and its
 *  comments read. */
async function open(theme, width, height = 900) {
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme, deviceScaleFactor: scale })
  const page = await context.newPage()
  page.on('pageerror', (e) => console.error('page error:', e.message))
  // The single editor without sharing (`?notabs&nopeer`): the page these
  // scenes were shot on before mission 10's item 5 made the plain URL a
  // workspace whose editors share (a tree before it ignores the flags).
  await page.goto(`${base}?notabs&nopeer`, { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => !!window.editor && document.querySelector('.ezco-mde-body') && window.editor.getText().length > 0, null, { timeout: 30000 })
  await page.waitForFunction(() => (window.editor.storage.comments?.comments().length ?? 0) > 0, null, { timeout: 10000 })
  // The theme: the context's colour scheme, which the demo follows
  // (`appearance.theme` is `auto` in a fresh vault). A tree from before
  // mission 10's item 1 has the title bar's switch instead, pressed there
  // as a person would.
  const toggle = page.getByRole('radio', { name: theme === 'dark' ? 'Dark' : 'Light' })
  if (await toggle.count()) {
    await toggle.click()
    await page.waitForFunction((t) => document.documentElement.getAttribute('data-theme') === t, theme)
  }
  await page.evaluate(() => document.fonts.ready)
  return { context, page }
}

/** Where `words` stand in the note (their first occurrence in prose). */
const rectOfWords = (page, words) =>
  page.evaluate((words) => {
    const walker = document.createTreeWalker(document.querySelector('.ezco-mde-body'), NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.data.indexOf(words)
      if (at < 0 || node.parentElement.closest('.cm-editor, .ezco-mde-comment-card')) continue
      const range = document.createRange()
      range.setStart(node, at)
      range.setEnd(node, at + words.length)
      const r = range.getBoundingClientRect()
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }
    }
    return null
  }, words)

/** Select `words` by dragging the pointer over them. */
async function select(page, words) {
  const r = await rectOfWords(page, words)
  if (!r) throw new Error(`"${words}" is not in the note`)
  const y = (r.top + r.bottom) / 2
  await page.mouse.move(r.left + 1, y)
  await page.mouse.down()
  await page.mouse.move((r.left + r.right) / 2, y, { steps: 4 })
  await page.mouse.move(r.right - 0.5, y, { steps: 4 })
  await page.mouse.up()
  await page.waitForFunction(() => !window.editor.state.selection.empty)
}

const DRAFT = '.ezco-mde-comment-card.is-draft'

/** Select `words` and open the composer for a new comment by its key. */
async function compose(page, words = 'This editor') {
  await select(page, words)
  await page.keyboard.press('Control+Alt+m')
  await page.waitForFunction((sel) => !!document.querySelector(sel)?.style.top, DRAFT)
  await page.waitForFunction((sel) => !!document.activeElement?.closest(sel), DRAFT)
}

/** The composer's one action: the last button it holds (before: after
 *  Cancel; after: the only one). */
const postButton = (page, scope) => page.locator(`${scope} button`).last()

/** Tab until the focus is on `button`. */
async function tabTo(page, button) {
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press('Tab')
    if (await button.evaluate((b) => document.activeElement === b)) return
  }
  throw new Error('Tab did not reach the composer’s button')
}

/** The thread of the demo's first comment, opened from its tag. */
async function openThread(page) {
  await (await tagInView(page)).click()
  await page.waitForFunction(() => !!document.querySelector('.ezco-mde-comment-card.is-active .ezco-mde-comment-reply'))
  await settle(page)
}

/** The demo's first comment's tag, the note scrolled by the wheel until
 *  it stands a third of the way down the window: its thread then opens
 *  whole, clear of the window's foot. */
async function tagInView(page) {
  const tag = page.locator('.ezco-mde-comment-tag[data-kind="comments"]').first()
  const view = page.viewportSize()
  await page.mouse.move(view.width / 2, view.height / 2)
  for (let i = 0; i < 20; i++) {
    const box = await tag.boundingBox()
    const off = box.y - view.height / 3
    if (Math.abs(off) < 24) break
    await page.mouse.wheel(0, off)
    await settle(page)
  }
  return tag
}

/** The reply field of the open thread pressed, the caret in it. */
async function reply(page) {
  await page.locator('.ezco-mde-comment-card.is-active .ezco-mde-comment-reply > .ezco-mde-comment-reply-field').last().click()
  await page.waitForFunction(() => !!document.activeElement?.closest('.ezco-mde-comment-reply-field.is-composing'))
}

/** The reader's own message in the open thread, put into its editor
 *  through its menu. */
async function edit(page) {
  const mine = page.locator('.ezco-mde-comment-card.is-active .ezco-mde-comment-message.is-mine').first()
  await mine.locator(':scope > .ezco-mde-comment-bubble').hover()
  await mine.locator(':scope > .ezco-mde-comment-bubble .ezco-mde-comment-menu-button').click()
  await page.locator('.ezco-mde-comment-menu [role^="menuitem"]', { hasText: 'Edit' }).first().click()
  await page.waitForFunction(() => !!document.activeElement?.closest('.ezco-mde-comment-bubble.is-editing'))
}

/** Two frames and the cards' short transitions over: what is shot is at rest. */
async function settle(page) {
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running' || a.effect?.getComputedTiming().iterations === Infinity), null, { timeout: 5000 }).catch(() => {})
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
}

// ── The pictures ────────────────────────────────────────────────────────────

/** A picture of what `selector` (its last match) holds, with the note
 *  around it: `above` px over it (the words it is about), a margin on the
 *  other sides for its shadow. */
async function shot(page, name, selector, { above = 56, side = 32, below = 32, left = 150 } = {}) {
  await settle(page)
  const file = path.join(out, `2-${name}-${suffix}.png`)
  if (!selector) {
    await page.locator('.mac-window').first().screenshot({ path: file })
  } else {
    const view = page.viewportSize()
    // The whole of it in the window (the fix round's 11: a thread cut at
    // the window's foot in one theme and whole in the other): the note
    // scrolled by the wheel until its foot and margin are in view.
    // (The foot is the demo's window's, which is shorter than the
    // viewport; the wheel is turned over the note, left of the card.)
    const frame = await page.locator('.mac-window').first().boundingBox()
    const foot = Math.min(view.height, frame ? frame.y + frame.height : view.height)
    let box = await page.locator(selector).last().boundingBox()
    for (let i = 0; box && i < 6; i++) {
      const over = box.y + box.height + 12 - foot
      if (over <= 0 || box.y - over < (frame?.y ?? 0) + above) break
      await page.mouse.move((frame?.x ?? 0) + 120, (frame?.y ?? 0) + (frame?.height ?? view.height) / 2)
      await page.mouse.wheel(0, Math.ceil(over) + 8)
      await settle(page)
      box = await page.locator(selector).last().boundingBox()
    }
    if (!box) throw new Error(`${name}: nothing at ${selector}`)
    const x = Math.max(0, Math.floor(box.x - left))
    const y = Math.max(0, Math.floor(box.y - above))
    const clip = { x, y, width: Math.min(view.width - x, Math.ceil(box.x + box.width + side) - x), height: Math.min(view.height - y, Math.ceil(box.y + box.height + below) - y) }
    await page.screenshot({ path: file, clip })
  }
  written.push(file)
  console.log('wrote', file)
}

const SHORT = 'Is this still true?'
const LONG = 'Is this still true? The list below says more than Markdown now, and the heading over it has not kept up with what was added since.'
const THREAD = '.ezco-mde-comment-margin .ezco-mde-comment-card.is-active'
const PANEL = '.ezco-mde-comment-margin:not(.is-floating)'

/** The scenes, by name: each opens its own context. */
const scenes = {
  // The composer for a new comment, wide: every state the item names.
  async composer(theme) {
    const { context, page } = await open(theme, 1400)
    await compose(page)
    await shot(page, `composer-${theme}-empty`, DRAFT)
    await page.keyboard.type(SHORT)
    await shot(page, `composer-${theme}-short`, DRAFT)
    await shot(page, `composer-${theme}-window`, null)
    const post = postButton(page, DRAFT)
    await post.hover()
    await shot(page, `composer-${theme}-hover`, DRAFT)
    await page.mouse.move(40, 400)
    await tabTo(page, post)
    await shot(page, `composer-${theme}-focus`, DRAFT)
    // Back in the field (as a person would: a click on its text), the
    // rest of a long comment typed.
    await page.locator(`${DRAFT} .ezco-mde-comment-text`).click()
    await page.keyboard.press('Control+End')
    await page.keyboard.type(LONG.slice(SHORT.length))
    await shot(page, `composer-${theme}-lines`, DRAFT)
    if (suffix === 'after') {
      // Everything typed deleted (select all, Backspace), then Backspace
      // in the empty field: the draft is gone and the composer with it.
      await page.keyboard.press('Control+a')
      await page.keyboard.press('Backspace')
      await shot(page, `composer-${theme}-emptied`, DRAFT)
      const at = await page.locator(DRAFT).boundingBox()
      await page.keyboard.press('Backspace')
      await page.waitForFunction((sel) => !document.querySelector(sel), DRAFT)
      await page.waitForFunction(() => window.editor.view.hasFocus())
      // The caret is back in the note, on the words: the editor then
      // draws its active block's mark, the 2px line of the block menu's
      // indicator at the paragraph's left, and its selection button.
      // Neither is the composer's, and this picture is of what the
      // composer leaves behind: so the caret is put down in a block
      // below the picture (a click on a heading there) and the pointer
      // parked in the title bar.
      await page.locator('.ezco-mde-body h3').first().click()
      await page.mouse.move(700, 30)
      await settle(page)
      const file = path.join(out, `2-composer-${theme}-closed-${suffix}.png`)
      await page.screenshot({ path: file, clip: { x: Math.max(0, at.x - 150), y: Math.max(0, at.y - 56), width: at.width + 182, height: at.height + 88 } })
      written.push(file)
      console.log('wrote', file)
    }
    await context.close()
  },
  // The same composer where the window is narrow: at 1000 and at 700 px
  // the card floats over the note.
  async narrow(theme) {
    for (const [width, label] of [[1000, '1000'], [700, 'narrow']]) {
      const { context, page } = await open(theme, width)
      await compose(page)
      await page.keyboard.type(SHORT)
      await shot(page, `composer-${theme}-${label}-short`, DRAFT, { left: 220 })
      if (width === 700) {
        await page.keyboard.type(LONG.slice(SHORT.length))
        await shot(page, `composer-${theme}-${label}-lines`, DRAFT, { left: 220 })
        await shot(page, `composer-${theme}-${label}-window`, null)
      }
      await context.close()
    }
  },
  // A thread's reply field: resting, then written in.
  async reply(theme) {
    const { context, page } = await open(theme, 1400)
    await openThread(page)
    await shot(page, `reply-${theme}-rest`, THREAD)
    await reply(page)
    await shot(page, `reply-${theme}-open`, THREAD)
    await page.keyboard.type('Agreed, and it diffs well.')
    await shot(page, `reply-${theme}-writing`, THREAD)
    const post = postButton(page, `${THREAD} .ezco-mde-comment-reply`)
    await tabTo(page, post)
    await shot(page, `reply-${theme}-focus`, THREAD)
    await context.close()
  },
  // A comment being edited, in its bubble.
  async edit(theme) {
    const { context, page } = await open(theme, 1400)
    await openThread(page)
    await edit(page)
    await shot(page, `edit-${theme}`, THREAD)
    await context.close()
    const narrow = await open(theme, 700)
    await openThread(narrow.page)
    await reply(narrow.page)
    await narrow.page.keyboard.type('Agreed, and it diffs well.')
    await shot(narrow.page, `reply-${theme}-narrow-writing`, THREAD, { left: 220 })
    await narrow.context.close()
  },
  // The panel beside the note (⌘⇧M): a card's reply field written in, and
  // the composer for a new comment, which floats over the note even then.
  async panel(theme) {
    const { context, page } = await open(theme, 1400)
    await tagInView(page)
    // The caret in the note (a click by the words commented on), then the key.
    const words = await rectOfWords(page, 'reads as a document')
    await page.mouse.click(words.left + 4, (words.top + words.bottom) / 2)
    await page.keyboard.press('Control+Shift+m')
    await page.waitForFunction((sel) => !!document.querySelector(sel), `${PANEL} .ezco-mde-comment-card`)
    await settle(page)
    await page.locator(`${PANEL} .ezco-mde-comment-card`).first().locator('.ezco-mde-comment-bubble.is-anchor .ezco-mde-comment-content').click()
    await page.waitForFunction((sel) => !!document.querySelector(sel), `${PANEL} .ezco-mde-comment-card.is-active .ezco-mde-comment-reply`)
    await settle(page)
    await reply(page)
    await page.keyboard.type('Agreed, and it diffs well.')
    await shot(page, `panel-${theme}-reply`, `${PANEL} .ezco-mde-comment-card.is-active`, { above: 24, left: 260, side: 16 })
    await edit(page)
    await shot(page, `panel-${theme}-edit`, `${PANEL} .ezco-mde-comment-card.is-active`, { above: 24, left: 260, side: 16 })
    await context.close()
  },
  // A thread opened within the note (`comments.inline`).
  async inline(theme) {
    const { context, page } = await open(theme, 1400)
    await page.evaluate(() => window.editor.storage.settings.set('comments.inline', true))
    await page.waitForFunction(() => window.editor.storage.settings.get('comments.inline') === true)
    await (await tagInView(page)).click()
    await page.waitForFunction(() => !!document.querySelector('.ezco-mde-comment-inline .ezco-mde-comment-card .ezco-mde-comment-reply'))
    await settle(page)
    await page.locator('.ezco-mde-comment-inline .ezco-mde-comment-reply > .ezco-mde-comment-reply-field').last().click()
    await page.waitForFunction(() => !!document.activeElement?.closest('.ezco-mde-comment-reply-field.is-composing'))
    await page.keyboard.type('Agreed, and it diffs well.')
    await shot(page, `inline-${theme}-reply`, '.ezco-mde-comment-inline .ezco-mde-comment-card', { left: 380, above: 72 })
    await context.close()
  },
}

try {
  for (const theme of themes) {
    for (const [name, scene] of Object.entries(scenes)) {
      if (only && only !== name) continue
      await scene(theme)
    }
  }
} finally {
  await browser.close()
}
console.log(`${written.length} pictures in ${out}`)
