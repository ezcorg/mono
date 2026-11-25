#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Mission 11: the contact sheet of `/work/handoff/shots-11/`.
//
// One self-contained `index.html` beside the shots: every item's before
// and after side by side. It names its images by relative path and runs
// no script, so it opens the same from a file URL and from any static
// server (`python3 -m http.server` in the folder).
//
//   node build-index.mjs --dir /work/handoff/shots-11
//
// A shot is `<item>-<what>-<the rest>-before.png` or `…-after.png`; two
// shots with the same name but for that last word are a pair. Item B's
// pairs are two designs of one scene, not two times: `B-<what>-lines-…`
// (today's look) beside `B-<what>-none-…` (borderless), shown as
// "lines" and "borderless". Shots with no partner are shown alone under
// their item. The words about each item are in `items.json` beside this
// script (the lead keeps them true to the record).
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const at = process.argv.indexOf('--dir')
if (at < 0) {
  console.error('usage: build-index.mjs --dir <the shots\' directory>')
  process.exit(2)
}
const dir = process.argv[at + 1]
const items = JSON.parse(fs.readFileSync(path.join(here, 'items.json'), 'utf8'))

const esc = (text) => String(text).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])

// ==============================================================================
// The shots, grouped: by item, then by subject, then paired
// ==============================================================================

/** A PNG's pixel size, read from its header (so the page can reserve each
 *  picture's room and nothing jumps as they load). */
function sizeOf(file) {
  const fd = fs.openSync(file, 'r')
  const head = Buffer.alloc(24)
  fs.readSync(fd, head, 0, 24, 0)
  fs.closeSync(fd)
  return { width: head.readUInt32BE(16), height: head.readUInt32BE(20) }
}

const shots = fs.readdirSync(dir).filter((name) => name.endsWith('.png')).sort()
const byItem = new Map()
for (const name of shots) {
  const stem = name.replace(/\.png$/, '')
  const match = /^([A-E]\d?)-([a-z0-9]+)-(.*)$/i.exec(stem)
  if (!match) continue
  const [, item, what, rest] = match
  // Item B pairs by design (a `lines` or `none` word anywhere in the
  // rest); every other item by time (the last word).
  const design = /(^|-)(lines|none)(-|$)/.exec(rest)
  let side = 'alone'
  let key = rest
  if (design && !/-(before|after)$/.test(rest)) {
    side = design[2] === 'lines' ? 'before' : 'after'
    key = rest.replace(/(^|-)(lines|none)(?=-|$)/, '').replace(/^-/, '')
  } else if (/-(before|after)$/.test(rest)) {
    side = /-before$/.test(rest) ? 'before' : 'after'
    key = rest.replace(/-(before|after)$/, '')
  }
  if (!byItem.has(item)) byItem.set(item, new Map())
  const subjects = byItem.get(item)
  if (!subjects.has(what)) subjects.set(what, new Map())
  const scenes = subjects.get(what)
  if (!scenes.has(key)) scenes.set(key, {})
  scenes.get(key)[side] = { name, ...sizeOf(path.join(dir, name)) }
}

/** A scene's key as words: "dark · narrow · hover". */
const words = (key) => key.split('-').filter(Boolean).join(' · ')

/** Light before dark, wide before narrow, rest before states: the order a
 *  reader compares in. */
function order(a, b) {
  const rank = (key) => (/(^|-)dark(-|$)/.test(key) ? 1000 : 0) + (/(^|-)(narrow|700|480|1000)(-|$)/.test(key) ? 100 : 0) + key.split('-').length
  return rank(a) - rank(b) || a.localeCompare(b)
}

const figure = (shot, label) =>
  shot
    ? `<figure><a href="${esc(shot.name)}"><img src="${esc(shot.name)}" width="${shot.width}" height="${shot.height}" loading="lazy" alt="${esc(label)}"></a><figcaption>${esc(label)}</figcaption></figure>`
    : `<figure class="none"><div>no ${esc(label)} shot: this state did not exist</div></figure>`

// ==============================================================================
// The page
// ==============================================================================

let body = ''
const suspects = []
let nav = ''
for (const item of items) {
  const subjects = byItem.get(String(item.id)) ?? new Map()
  let count = 0
  let inner = ''
  // The subjects in the order `items.json` names them, then any others.
  const named = Object.keys(item.subjects ?? {}).filter((what) => subjects.has(what))
  const ordered = [...named, ...[...subjects.keys()].filter((what) => !named.includes(what))]
  for (const what of ordered) {
    const scenes = subjects.get(what)
    const keys = [...scenes.keys()].sort(order)
    const pairs = keys.filter((key) => scenes.get(key).before && scenes.get(key).after)
    const beforeOnly = keys.filter((key) => scenes.get(key).before && !scenes.get(key).after)
    const afterOnly = keys.filter((key) => scenes.get(key).after && !scenes.get(key).before)
    const alone = keys.filter((key) => scenes.get(key).alone)
    count += keys.length
    const title = item.subjects?.[what] ?? what
    inner += `<h3>${esc(title)}</h3>`
    if (item.notes?.[what]) inner += `<p class="note">${item.notes[what]}</p>`
    for (const key of pairs) {
      // A capture that misses its element shoots the whole page and says
      // nothing (the final pass found one such picture on the sheet): a
      // pair whose two sizes are far apart is named here, to be looked
      // at. Item B's pairs are two designs of one scene and may differ
      // by a docked panel, never by this much either.
      const [b, a] = [scenes.get(key).before, scenes.get(key).after]
      const ratio = (a.width * a.height) / (b.width * b.height)
      if (ratio > 1.6 || ratio < 1 / 1.6) suspects.push(`${b.name} ${b.width}x${b.height} / ${a.name} ${a.width}x${a.height}`)
      inner += `<div class="pair"><div class="scene">${esc(words(key))}</div>${figure(scenes.get(key).before, item.sides?.[0] ?? 'before')}${figure(scenes.get(key).after, item.sides?.[1] ?? 'after')}</div>`
    }
    if (afterOnly.length) {
      inner += `<h4>${esc(item.sides?.[1] ?? 'After')} only${item.sides ? '' : ' (states that are new)'}</h4><div class="grid">${afterOnly.map((key) => figure(scenes.get(key).after, words(key))).join('')}</div>`
    }
    if (beforeOnly.length) {
      inner += `<h4>${esc(item.sides?.[0] ?? 'Before')} only${item.sides ? '' : ' (what is gone)'}</h4><div class="grid">${beforeOnly.map((key) => figure(scenes.get(key).before, words(key))).join('')}</div>`
    }
    if (alone.length) {
      inner += `<div class="grid">${alone.map((key) => figure(scenes.get(key).alone, words(key))).join('')}</div>`
    }
  }
  nav += `<a href="#item-${item.id}"><b>${item.id}</b> ${esc(item.short)}</a>`
  body += `<section id="item-${item.id}"><header><span class="num">${item.id}</span><h2>${esc(item.title)}</h2></header>`
  body += `<blockquote>${item.words}</blockquote>`
  if (item.built) body += `<p class="built">${item.built}</p>`
  body += count ? inner : '<p class="note">No shots yet.</p>'
  body += '</section>'
}

const css = `
:root { color-scheme: light dark; --bg: #fbfbfa; --fg: #1d1d1f; --muted: #6e6e73; --line: #e3e3e0; --card: #fff; --accent: #1a73e8; }
@media (prefers-color-scheme: dark) { :root { --bg: #161617; --fg: #f2f2f2; --muted: #a1a1a6; --line: #333336; --card: #1f1f21; --accent: #6aa9ff; } }
* { box-sizing: border-box; }
html { scroll-padding-top: 64px; }
body { margin: 0; background: var(--bg); color: var(--fg); font: 15px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; }
.top { position: sticky; top: 0; z-index: 2; display: flex; gap: 4px; align-items: center; padding: 10px 24px; background: color-mix(in srgb, var(--bg) 88%, transparent); backdrop-filter: blur(10px); border-bottom: 1px solid var(--line); overflow-x: auto; white-space: nowrap; }
.top strong { margin-right: 16px; font-weight: 650; }
.top a { color: var(--muted); text-decoration: none; padding: 4px 10px; border-radius: 7px; font-size: 13px; }
.top a:hover { background: var(--line); color: var(--fg); }
.top a b { color: var(--fg); margin-right: 4px; }
main { max-width: 1760px; margin: 0 auto; padding: 8px 24px 96px; }
.lede { max-width: 76ch; color: var(--muted); margin: 28px 0 8px; }
section { padding-top: 40px; }
section > header { display: flex; align-items: baseline; gap: 14px; }
.num { font: 650 13px/1 ui-monospace, monospace; color: var(--bg); background: var(--fg); border-radius: 6px; padding: 5px 8px; }
h2 { font-size: 26px; line-height: 1.2; margin: 0; letter-spacing: -0.01em; }
h3 { font-size: 17px; margin: 36px 0 6px; }
h4 { font-size: 12px; font-weight: 600; color: var(--muted); margin: 22px 0 8px; text-transform: none; }
blockquote { margin: 14px 0 0; padding: 2px 0 2px 16px; border-left: 3px solid var(--line); color: var(--muted); max-width: 86ch; }
.built, .note { max-width: 86ch; margin: 12px 0 0; }
.note { color: var(--muted); font-size: 14px; }
code { font: 13px ui-monospace, monospace; background: color-mix(in srgb, var(--line) 60%, transparent); padding: 1px 5px; border-radius: 4px; }
.pair { display: grid; grid-template-columns: 1fr 1fr; gap: 6px 20px; margin-top: 18px; align-items: start; }
.pair .scene { grid-column: 1 / -1; font: 600 12px/1 ui-monospace, monospace; color: var(--muted); letter-spacing: 0.02em; }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(420px, 1fr)); gap: 20px; margin-top: 10px; align-items: start; }
figure { margin: 0; min-width: 0; }
figure a { display: block; background: var(--card); border: 1px solid var(--line); border-radius: 10px; overflow: hidden; }
figure img { display: block; max-width: 100%; height: auto; margin: 0 auto; }
figcaption { font-size: 12px; color: var(--muted); margin: 6px 2px 0; }
figure.none div { border: 1px dashed var(--line); border-radius: 10px; color: var(--muted); font-size: 13px; padding: 28px 16px; text-align: center; }
@media (max-width: 900px) { .pair { grid-template-columns: 1fr; } }
`

const html = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Mission 11: before and after</title>
<style>${css}</style>
<nav class="top"><strong>Mission 11</strong>${nav}</nav>
<main>
<p class="lede">Every item the maintainer asked for, as he will first see it: today's on the left, the built change on the right (item B: the look with lines on the left, borderless on the right), taken from the running demo, eznote's browser harness and, where a shot's name says <code>eznote-bare</code>, <code>-client</code> or <code>-plain</code>, the release eznote's real window (headless sway; Xvfb with openbox), by the scripts in <code>docs/agent-2026-11-13/shots-11/</code>. A picture opens at full size. ${shots.length} shots.</p>
${body}
</main>
</html>
`
fs.writeFileSync(path.join(dir, 'index.html'), html)
console.log(`wrote ${path.join(dir, 'index.html')}: ${shots.length} shots, ${items.length} items`)
if (suspects.length) console.log(`pairs whose sizes are far apart (look at each):\n  ${suspects.join('\n  ')}`)
