// SPDX-License-Identifier: AGPL-3.0-only
// ==============================================================================
// Three panes as working prototypes (the second round)
// ==============================================================================
//
// Not pictures: each is one HTML file with a little script, on the app's
// tokens (../mockups/tokens.css) and the proposed system (../mockups/
// system.css), with real hover and focus and the keyboard model the
// proposal describes. capture/proto.mjs drives them and shoots their states.
//
//   panebar.html   pane bar A: names, not paths; two panes; the narrow fold
//   rail.html      outline A over tree A: forty files, long names, the keys
//   history.html   history A: rows by day, the shown version framed
//
// `?empty` gives each its empty state; `?dark` its dark theme.
//
//   node make.mjs
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { files, MAIN } from '../capture/vault.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))

const head = (title, css) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${title}</title>
<link rel="stylesheet" href="../mockups/tokens.css"><link rel="stylesheet" href="../mockups/frame.css"><link rel="stylesheet" href="../mockups/system.css">
<style>
body { overflow: hidden; }
:focus { outline: none; }
.row:hover { background: var(--ezco-mde-context-menu-item-bg-hover); }
.row.is-current:hover { background: var(--ezco-mde-row-current-bg); }
.row:focus-visible { box-shadow: var(--ezco-mde-focus-ring) inset; }
.row.is-current:focus-visible { box-shadow: inset 3px 0 0 var(--ezco-mde-row-current-bar), var(--ezco-mde-focus-ring) inset; }
.notebody { outline: none; }
.notebody:focus-visible { box-shadow: none; }
${css}
</style>
<script>
  // The theme before the first paint, from the URL (no flash).
  if (new URLSearchParams(location.search).has('dark')) document.documentElement.dataset.theme = 'dark'
</script></head>`

const toggle = `<div class="toggle" aria-label="Color theme"><span>☀</span><span>◐</span><b>☾</b></div>`

// ------------------------------------------------------------------------------
// 1. Pane bar A
// ------------------------------------------------------------------------------

const panebar = `${head('Prototype: pane bar A', `
.tabs { display: flex; align-items: flex-end; min-width: 0; height: 100%; }
.strip { display: flex; align-items: flex-end; gap: 2px; min-width: 0; height: 100%; overflow: hidden; }
.tab { flex: 0 1 auto; min-width: calc(8ch + 40px); max-width: 200px; height: 28px; display: flex; align-items: center; gap: 6px; padding: 0 6px 0 10px; border-radius: 6px 6px 0 0; font: 400 13px/18px var(--ezco-mde-chrome-font); color: var(--ezco-mde-ink-muted); white-space: nowrap; border: 1px solid transparent; border-bottom: 0; position: relative; cursor: default; }
.tab .name { overflow: hidden; text-overflow: ellipsis; min-width: 8ch; flex: 0 1 auto; }
/* The floor: eight characters of a name (and a twin's folder's first ones). */
.tab:has(.dir) { min-width: calc(11ch + 46px); }
/* A twin's folder gives way before its name does. */
.tab .dir { color: var(--ezco-mde-ink-muted); flex: 0 100 auto; min-width: 2.5ch; overflow: hidden; text-overflow: ellipsis; }
.tab .x { flex: none; width: 16px; height: 16px; display: inline-flex; align-items: center; justify-content: center; border-radius: 4px; font: 400 12px/1 var(--ezco-mde-chrome-font); color: var(--ezco-mde-ink-muted); visibility: hidden; }
.tab:hover { background: var(--ezco-mde-context-menu-item-bg-hover); color: var(--ezco-mde-fg); }
.tab:hover .x, .tab.is-shown .x, .tab:focus-visible .x { visibility: visible; }
.tab .x:hover { background: var(--ezco-mde-context-menu-item-bg-hover); color: var(--ezco-mde-fg); }
.tab.is-shown { flex: 0 0.2 auto; color: var(--ezco-mde-fg); background: var(--ezco-mde-bg); border-color: var(--ezco-mde-divider); margin-bottom: -1px; height: 29px; }
.tab:focus-visible { box-shadow: var(--ezco-mde-focus-ring) inset; }
.pane-head.is-focused .tab.is-shown::before { content: ''; position: absolute; left: -1px; right: -1px; top: -1px; height: 2px; border-radius: 2px 2px 0 0; background: var(--ezco-mde-accent); }
.more { display: none; flex: none; height: 24px; margin: 0 0 3px 4px; padding: 0 8px; align-items: center; border-radius: 5px; border: 0; background: transparent; font: 400 12px/16px var(--ezco-mde-chrome-font); color: var(--ezco-mde-ink-muted); white-space: nowrap; box-shadow: 0 0 0 1px var(--ezco-mde-divider); }
.more:hover { color: var(--ezco-mde-fg); background: var(--ezco-mde-context-menu-item-bg-hover); }
.more:focus-visible { box-shadow: var(--ezco-mde-focus-ring); }
.pane-head.folded .strip > .tab:not(.is-shown) { display: none; }
.pane-head.folded .more { display: inline-flex; }
/* Folded and still short of room (two panes at 480): the shown tab's name
   gives way to an ellipsis rather than slide under the count. */
.pane-head.folded .tab.is-shown { flex: 0 1 auto; min-width: 0; }
.pane-head.folded .tab.is-shown .name { min-width: 3ch; }
.list { max-height: 60vh; overflow-y: auto; }
.add { flex: none; height: 28px; width: 28px; border: 0; background: transparent; color: var(--ezco-mde-ink-muted); font: 400 16px/1 var(--ezco-mde-chrome-font); border-radius: 5px; }
.add:hover { background: var(--ezco-mde-context-menu-item-bg-hover); color: var(--ezco-mde-fg); }
.add:focus-visible { box-shadow: var(--ezco-mde-focus-ring) inset; }
.list { position: absolute; z-index: 9; width: 260px; padding: 4px; background: var(--ezco-mde-context-menu-bg); border: 1px solid var(--ezco-mde-context-menu-border); border-radius: 8px; box-shadow: var(--ezco-mde-chrome-shadow); }
.list .row { cursor: default; }
.pane .note { left: 48px; right: 24px; width: auto; max-width: 760px; }
.pane .note h1 { font-size: 44px; }
.say { position: absolute; left: 12px; bottom: 10px; font: 400 12px/16px var(--ezco-mde-chrome-font); color: var(--ezco-mde-ink-muted); }
`)}
<body><div class="win"><div class="head"><div class="panes-head" id="heads"></div>${toggle}</div><div class="body" id="bodies"></div></div>
<script>
const PANES = [
  { tabs: [['Pruning plan', 'garden'], ['Inbox', ''], ['Soil tests', 'garden'], ['Apples', 'garden/varieties'], ['Reading list', ''], ['A very long note about grafting heritage apples onto dwarfing rootstock', 'writing/research']], shown: 2 },
  { tabs: [['Orchard map', 'garden'], ['Notes from Ruth', 'writing'], ['Plan', 'journal/2025'], ['Plan', 'journal/2026']], shown: 1 },
]
// \`?many\`: forty-six tabs in the first pane (the list must scroll).
if (new URLSearchParams(location.search).has('many')) for (let n = 1; n <= 40; n++) PANES[0].tabs.push(['Journal ' + n, 'journal/2026'])
let focused = 0
const empty = new URLSearchParams(location.search).has('empty')
if (empty) { PANES.length = 1; PANES[0].tabs = []; PANES[0].shown = -1 }
// A name twice in a pane's tabs shows the shortest folder that tells them apart.
const label = (pane, i) => {
  const [name, dir] = pane.tabs[i]
  const twins = pane.tabs.filter(([n], j) => j !== i && n === name).map(([, d]) => d.split('/'))
  if (!twins.length || !dir) return null
  const parts = dir.split('/')
  for (let k = 1; k <= parts.length; k++) {
    const mine = parts.slice(-k).join('/')
    if (!twins.some((t) => t.slice(-k).join('/') === mine)) return mine
  }
  return dir
}
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;')
const heads = document.getElementById('heads'), bodies = document.getElementById('bodies')
let list = null

function render(keep) {
  heads.innerHTML = ''; bodies.innerHTML = ''
  PANES.forEach((pane, p) => {
    const h = document.createElement('div')
    h.className = 'pane-head' + (p === focused ? ' is-focused' : '')
    const tabs = pane.tabs.map(([name], i) => {
      const dir = label(pane, i)
      return '<div class="tab' + (i === pane.shown ? ' is-shown' : '') + '" role="tab" aria-selected="' + (i === pane.shown) + '" tabindex="' + (i === pane.shown ? 0 : -1) + '" data-i="' + i + '" title="' + esc((pane.tabs[i][1] ? pane.tabs[i][1] + '/' : '') + name) + '.md">' + (dir ? '<span class="dir">' + esc(dir) + ' /</span>' : '') + '<span class="name">' + esc(name) + '</span><span class="x" role="button" aria-label="Close ' + esc(name) + '">×</span></div>'
    }).join('')
    const others = pane.tabs.length - 1
    h.innerHTML = '<div class="tabs"><div class="strip" role="tablist" aria-label="Tabs">' + tabs + '</div><button class="more" aria-haspopup="menu">' + others + ' more ▾</button><button class="add" aria-label="New tab">+</button></div>'
    h.dataset.p = p
    heads.appendChild(h)
    const b = document.createElement('div')
    b.className = 'pane split'
    const t = pane.tabs[pane.shown]
    b.innerHTML = '<div class="gutter"></div><div class="note"><div class="notebody" tabindex="0" data-p="' + p + '">' + (t ? '<h1 data-g="H1">' + esc(t[0]) + '</h1><p data-g="¶">' + (t[1] ? 'In ' + esc(t[1]) + '. ' : '') + 'The note shown in this pane.</p>' : '<p style="color:var(--ezco-mde-ink-muted);font-family:var(--ezco-mde-chrome-font);font-size:13px">No note open. Ctrl P finds one; Ctrl N makes one.</p>') + '</div></div>'
    bodies.appendChild(b)
  })
  fold()
  if (keep) keep()
}
// The narrow fallback: when the tabs at their floors (about eight
// characters: a name still read) do not fit, the other
// tabs fold into the count (pane bar B's list), the shown one keeps its name.
function fold() {
  for (const h of heads.children) {
    h.classList.remove('folded')
    const strip = h.querySelector('.strip')
    if (strip.scrollWidth > strip.clientWidth + 1) h.classList.add('folded')
  }
}
addEventListener('resize', () => { closeList(); fold() })

function show(p, i, focusTab) {
  PANES[p].shown = i; focused = p
  render(() => { if (focusTab) heads.children[p].querySelector('.tab.is-shown')?.focus() })
}
function closeTab(p, i) {
  const pane = PANES[p]
  pane.tabs.splice(i, 1)
  if (pane.shown >= pane.tabs.length) pane.shown = pane.tabs.length - 1
  else if (i < pane.shown) pane.shown--
  // The last tab closed: the focus to the pane's note, never to the body.
  render(() => (heads.children[p].querySelector('.tab.is-shown') ?? bodies.children[p].querySelector('.notebody')).focus())
}
let untitled = 0
function newTab(p) {
  PANES[p].tabs.push([untitled++ ? 'Untitled ' + untitled : 'Untitled', ''])
  show(p, PANES[p].tabs.length - 1, true)
}
function openList(p) {
  closeList()
  const h = heads.children[p], btn = h.querySelector('.more'), r = btn.getBoundingClientRect()
  list = document.createElement('div')
  list.className = 'list'; list.setAttribute('role', 'menu')
  list.style.left = Math.min(r.left, innerWidth - 270) + 'px'; list.style.top = r.bottom + 4 + 'px'
  list.innerHTML = PANES[p].tabs.map(([n, d], i) => '<div class="row' + (i === PANES[p].shown ? ' is-current' : '') + '" role="menuitem" tabindex="-1" data-i="' + i + '"><span class="name">' + esc(n) + '</span><span class="spacer"></span><span class="meta">' + esc(d) + '</span></div>').join('') + '<div class="row muted" role="menuitem" tabindex="-1" data-new="1">+ New tab<span class="spacer"></span><span class="kbd">Ctrl T</span></div>'
  list.dataset.p = p
  document.body.appendChild(list)
  list.querySelector('.row')?.focus()
}
function closeList(back) {
  if (!list) return
  const p = +list.dataset.p
  list.remove(); list = null
  if (back) heads.children[p]?.querySelector('.more')?.focus()
}

heads.addEventListener('click', (e) => {
  const h = e.target.closest('.pane-head'); if (!h) return
  const p = +h.dataset.p
  if (e.target.closest('.x')) return closeTab(p, +e.target.closest('.tab').dataset.i)
  const tab = e.target.closest('.tab'); if (tab) return show(p, +tab.dataset.i, true)
  if (e.target.closest('.more')) return openList(p)
  if (e.target.closest('.add')) return newTab(p)
})
bodies.addEventListener('mousedown', (e) => { const n = e.target.closest('.notebody'); if (n && +n.dataset.p !== focused) { focused = +n.dataset.p; for (const h of heads.children) h.classList.toggle('is-focused', +h.dataset.p === focused) } })
bodies.addEventListener('focusin', (e) => { const n = e.target.closest('.notebody'); if (n) { focused = +n.dataset.p; for (const h of heads.children) h.classList.toggle('is-focused', +h.dataset.p === focused) } })

// The keys: the strip is one Tab stop; ←/→ move between visible tabs,
// Home/End, Enter or Space shows, Delete closes, Escape goes to the note.
heads.addEventListener('keydown', (e) => {
  const h = e.target.closest('.pane-head'); if (!h) return
  const p = +h.dataset.p
  if (e.target.classList.contains('more') && (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown')) { e.preventDefault(); return openList(p) }
  const tab = e.target.closest('.tab'); if (!tab) return
  const visible = [...h.querySelectorAll('.tab')].filter((t) => t.offsetWidth > 0)
  const at = visible.indexOf(tab)
  const go = (t) => { if (!t) return; visible.forEach((v) => (v.tabIndex = -1)); t.tabIndex = 0; t.focus() }
  if (e.key === 'ArrowRight') { e.preventDefault(); go(visible[at + 1]) }
  else if (e.key === 'ArrowLeft') { e.preventDefault(); go(visible[at - 1]) }
  else if (e.key === 'Home') { e.preventDefault(); go(visible[0]) }
  else if (e.key === 'End') { e.preventDefault(); go(visible[visible.length - 1]) }
  else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); show(p, +tab.dataset.i, true) }
  else if (e.key === 'Delete') { e.preventDefault(); closeTab(p, +tab.dataset.i) }
  else if (e.key === 'Escape') { e.preventDefault(); bodies.children[p].querySelector('.notebody').focus() }
})
document.addEventListener('keydown', (e) => {
  if (!list || !list.contains(e.target)) return
  const rows = [...list.querySelectorAll('.row')], at = rows.indexOf(e.target)
  if (e.key === 'ArrowDown') { e.preventDefault(); rows[Math.min(at + 1, rows.length - 1)].focus() }
  else if (e.key === 'ArrowUp') { e.preventDefault(); rows[Math.max(at - 1, 0)].focus() }
  else if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); closeList(true) }
  else if (e.key === 'Enter') { e.preventDefault(); const p = +list.dataset.p, i = e.target.dataset.i, made = e.target.dataset.new; closeList(); if (made) newTab(p); else if (i !== undefined) show(p, +i, true) }
})
document.addEventListener('mousedown', (e) => { if (list && !list.contains(e.target) && !e.target.closest('.more')) closeList() })
// The order a pane's parts are reached in: its head (the strip, the count,
// "+"), then its note, then the next pane's head. The heads stand in one row
// above the notes in the DOM, so Tab and Shift+Tab are routed by pane.
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Tab' || list) return
  const note = e.target.closest?.('.notebody'), head = e.target.closest?.('.pane-head')
  const stops = (p) => [...heads.children[p].querySelectorAll('.tab.is-shown, .more, .add')].filter((x) => x.offsetWidth > 0)
  if (note && e.shiftKey) { e.preventDefault(); stops(+note.dataset.p).at(-1)?.focus() }
  else if (note && !e.shiftKey && heads.children[+note.dataset.p + 1]) { e.preventDefault(); stops(+note.dataset.p + 1)[0]?.focus() }
  else if (head) {
    const p = +head.dataset.p, st = stops(p), at = e.target.closest('.tab') ? 0 : st.indexOf(e.target.closest('.more, .add'))
    if (!e.shiftKey && at === st.length - 1) { e.preventDefault(); bodies.children[p].querySelector('.notebody').focus() }
    else if (e.shiftKey && at === 0 && p > 0) { e.preventDefault(); bodies.children[p - 1].querySelector('.notebody').focus() }
    else if (at >= 0) { e.preventDefault(); st[at + (e.shiftKey ? -1 : 1)]?.focus() }
  }
})
render()
</script></body></html>
`

// ------------------------------------------------------------------------------
// 2. The rail: outline A over tree A
// ------------------------------------------------------------------------------

// The vault's notes, the long name added, its own `comments/` left out (the
// filter in file-tree.ts this proposes).
const LONG = 'writing/research/A very long note about grafting heritage apples onto dwarfing rootstock.md'
const paths = [...Object.keys(files), LONG, 'garden/orchard-map.svg'].filter((p) => !p.startsWith('comments/')).sort()
const HEADINGS = [[1, 'Pruning plan, winter 2026'], [2, 'Before the first frost'], [3, 'The old Bramley'], [4, 'Leaders'], [5, 'Tip-bearers'], [6, 'Spur thinning on the north side'], [3, 'The hedge line'], [2, 'The young trees'], [3, "Ashmead's Kernel"], [3, 'Blenheim Orange'], [2, 'Tools and timing'], [2, 'Open questions']]

const rail = `${head('Prototype: the rail, outline A over tree A', `
.rail { padding-top: 6px; overflow: hidden; display: flex; flex-direction: column; }
/* Two lists, each scrolling on its own: End in the tree never scrolls the
   outline away. */
#outline { flex: 0 1 auto; max-height: 45%; overflow-y: auto; }
#tree { flex: 1 1 0; overflow-y: auto; min-height: 0; }
/* The whole of a long name while the keyboard is on it, not only in a
   tooltip. */
#tree .row:focus-visible { height: auto; min-height: 28px; white-space: normal; }
#tree .row:focus-visible .name { white-space: normal; overflow-wrap: anywhere; }
.rail .split { margin: 10px 4px 8px; border-top: 1px solid var(--ezco-mde-divider); }
.rail .row { cursor: default; }
.rail .row .name { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.dot { color: var(--ezco-mde-ink-muted); margin-right: -4px; }
.chev svg { transition: transform var(--ezco-mde-motion); }
[aria-expanded="true"] > .chev svg { transform: rotate(90deg); }
.note .say { font: 400 13px/18px var(--ezco-mde-chrome-font); color: var(--ezco-mde-ink-muted); margin-top: 18px; }
/* Under 720px the outline goes (the app's container rule); the tree,
   asked for, stays. Under 600px the tree lies over the note's start, with a
   shadow, rather than squeezing the note to 200px. */
@media (max-width: 719px) { #outline, .rail .split { display: none; } .rail { display: flex !important; width: 220px; padding-left: 4px; } .gutter { left: 220px; } .note { left: 268px; } }
@media (max-width: 599px) { .rail { width: 240px; z-index: 3; box-shadow: var(--ezco-mde-chrome-shadow); } .gutter { left: 0; } .note { left: 48px; } }
`)}
<body><div class="win"><div class="head"><div class="panes-head"><div class="pane-head is-focused"><div style="height:28px;display:flex;align-items:center;padding:0 10px;border:1px solid var(--ezco-mde-divider);border-bottom:0;border-radius:6px 6px 0 0;margin-bottom:-1px;background:var(--ezco-mde-bg);font:400 13px/18px var(--ezco-mde-chrome-font)" id="tabname">Pruning plan</div></div></div>${toggle}</div>
<div class="body"><div class="pane"><div class="rail surface keep"><div id="outline" role="tree" aria-label="Document outline"></div><div class="split"></div><div id="tree" role="tree" aria-label="Files"></div></div><div class="gutter"></div><div class="note"><div class="notebody" tabindex="0" id="note"></div></div></div></div></div>
<script>
const PATHS = ${JSON.stringify(paths)}
const HEADINGS = ${JSON.stringify(HEADINGS)}
const empty = new URLSearchParams(location.search).has('empty')
let current = ${JSON.stringify(MAIN)}, section = 2
const open = new Set(['garden', 'garden/varieties', 'writing', 'writing/research'])
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;')
const chev = '<span class="chev"><svg viewBox="0 0 16 16"><path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></span>'
// The tree's rows from the paths: folders first, then files, a level each.
function rows() {
  if (empty) return []
  const kids = new Map()
  for (const p of PATHS) { const parts = p.split('/'); for (let i = 0; i < parts.length; i++) { const parent = parts.slice(0, i).join('/'), self = parts.slice(0, i + 1).join('/'); if (!kids.has(parent)) kids.set(parent, new Set()); kids.get(parent).add(self) } }
  const isDir = (p) => kids.has(p)
  const out = []
  const walk = (dir, depth) => { const list = [...(kids.get(dir) ?? [])].sort((a, b) => (isDir(b) - isDir(a)) || a.localeCompare(b)); for (const p of list) { out.push({ path: p, depth, dir: isDir(p) }); if (isDir(p) && open.has(p)) walk(p, depth + 1) } }
  walk('', 0)
  return out
}
let focusPath = current
function renderTree() {
  const t = document.getElementById('tree')
  const rs = rows()
  if (!rs.length) { t.innerHTML = '<div class="empty-line">No notes yet. <b>Ctrl N</b> makes one; or drop files here.</div>'; return }
  if (!rs.some((r) => r.path === focusPath)) focusPath = rs[0].path
  t.innerHTML = rs.map((r) => {
    const name = r.path.split('/').pop(), note = name.endsWith('.md')
    const shown = note ? name.slice(0, -3) : name
    const lead = r.dir ? chev : note ? '<span class="chev"></span>' : '<span class="glyph">\\uf1c5</span>'
    return '<div class="row' + (r.path === current ? ' is-current' : '') + '" role="treeitem" aria-level="' + (r.depth + 1) + '"' + (r.dir ? ' aria-expanded="' + open.has(r.path) + '"' : '') + (r.path === current ? ' aria-current="page"' : '') + ' tabindex="' + (r.path === focusPath ? 0 : -1) + '" data-path="' + esc(r.path) + '" title="' + esc(r.path) + '" style="padding-left:' + (4 + r.depth * 16) + 'px">' + lead + '<span class="name">' + esc(shown) + '</span>' + (!r.dir && !note ? '<span class="meta">' + name.split('.').pop() + '</span>' : '') + '</div>'
  }).join('')
}
// The outline is the shown note's: the main note's headings, another
// note's title alone.
const headingsOf = () => (current === ${JSON.stringify(MAIN)} ? HEADINGS : [[1, current.split('/').pop().replace(/\.md$/, '')]])
function renderOutline(focusAt) {
  const o = document.getElementById('outline')
  if (empty) { o.innerHTML = '<div class="empty-line">No headings yet. A line starting with <b>#</b> makes one.</div>'; return }
  if (section >= headingsOf().length) section = 0
  o.innerHTML = headingsOf().map(([level, name], i) => '<div class="row' + (i === section ? ' is-current' : '') + (level > 2 ? ' muted' : '') + '" role="treeitem" aria-level="' + (level - 1) + '" tabindex="' + (i === section ? 0 : -1) + '" data-i="' + i + '" style="padding-left:' + (8 + Math.min(level - 1, 3) * 12) + 'px">' + (level > 4 ? '<span class="dot">' + (level > 5 ? '··' : '·') + '</span>' : '') + '<span class="name">' + esc(name) + '</span></div>').join('')
  if (focusAt !== undefined) document.querySelector('#outline [data-i="' + focusAt + '"]')?.focus()
}
function renderNote() {
  const name = current.split('/').pop().replace(/\\.md$/, '')
  document.getElementById('tabname').textContent = empty ? 'New tab' : name
  document.getElementById('note').innerHTML = empty ? '<p class="say">An empty vault: the note\\'s place says how to begin.</p>' : '<h1 data-g="H1">' + esc(name) + '</h1>' + (current.endsWith('Pruning plan.md') ? '<h3 data-g="H3">' + esc(headingsOf()[section][1]) + '</h3><p data-g="¶">The outline\\'s current row is the section in view.</p>' : '<p data-g="¶">Opened from the tree.</p>')
}
renderOutline(); renderTree(); renderNote()

// The tree's keys (WAI-ARIA's tree): ↑↓ Home End move; → opens a folder or
// goes in; ← closes it or goes to the parent; Enter opens a note; Escape
// goes back to the note.
document.getElementById('tree').addEventListener('keydown', (e) => {
  const el = e.target.closest('[role="treeitem"]'); if (!el) return
  const items = [...document.querySelectorAll('#tree [role="treeitem"]')], at = items.indexOf(el), p = el.dataset.path
  const go = (x) => { if (!x) return; focusPath = x.dataset.path; items.forEach((i) => (i.tabIndex = -1)); x.tabIndex = 0; x.focus() }
  const refocus = () => { renderTree(); document.querySelector('#tree [data-path="' + CSS.escape(focusPath) + '"]')?.focus() }
  if (e.key === 'ArrowDown') { e.preventDefault(); go(items[at + 1]) }
  else if (e.key === 'ArrowUp') { e.preventDefault(); go(items[at - 1]) }
  else if (e.key === 'Home') { e.preventDefault(); go(items[0]) }
  else if (e.key === 'End') { e.preventDefault(); go(items[items.length - 1]) }
  else if (e.key === 'ArrowRight' && el.hasAttribute('aria-expanded')) { e.preventDefault(); if (!open.has(p)) { open.add(p); refocus() } else go(items[at + 1]) }
  else if (e.key === 'ArrowLeft') { e.preventDefault(); if (open.has(p)) { open.delete(p); refocus() } else { const parent = p.split('/').slice(0, -1).join('/'); if (parent) { focusPath = parent; refocus() } } }
  else if (e.key === 'Enter') { e.preventDefault(); if (el.hasAttribute('aria-expanded')) { open.has(p) ? open.delete(p) : open.add(p); refocus() } else { current = p; renderNote(); renderOutline(); refocus() } }
  else if (e.key === 'Escape') { e.preventDefault(); document.getElementById('note').focus() }
})
document.getElementById('tree').addEventListener('click', (e) => {
  const el = e.target.closest('[role="treeitem"]'); if (!el) return
  focusPath = el.dataset.path
  if (el.hasAttribute('aria-expanded')) { open.has(focusPath) ? open.delete(focusPath) : open.add(focusPath) } else { current = focusPath; renderNote(); renderOutline() }
  renderTree(); document.querySelector('#tree [data-path="' + CSS.escape(focusPath) + '"]')?.focus()
})
// The outline's keys: one Tab stop; ↑↓ Home End move; Enter goes to the
// heading (it becomes the section in view); Escape back to the note.
document.getElementById('outline').addEventListener('keydown', (e) => {
  const items = [...document.querySelectorAll('#outline .row')], at = items.indexOf(e.target); if (at < 0) return
  const go = (x) => { if (!x) return; items.forEach((i) => (i.tabIndex = -1)); x.tabIndex = 0; x.focus() }
  if (e.key === 'ArrowDown') { e.preventDefault(); go(items[at + 1]) }
  else if (e.key === 'ArrowUp') { e.preventDefault(); go(items[at - 1]) }
  else if (e.key === 'Home') { e.preventDefault(); go(items[0]) }
  else if (e.key === 'End') { e.preventDefault(); go(items[items.length - 1]) }
  else if (e.key === 'Enter') { e.preventDefault(); section = at; renderOutline(at); renderNote() }
  else if (e.key === 'Escape') { e.preventDefault(); document.getElementById('note').focus() }
})
document.getElementById('outline').addEventListener('click', (e) => { const r = e.target.closest('.row'); if (!r) return; section = +r.dataset.i; renderOutline(section); renderNote() })
// Type-ahead in the tree: letters typed within half a second find the next
// row whose name starts with them.
let typed = '', typedAt = 0
document.getElementById('tree').addEventListener('keydown', (e) => {
  if (e.key.length !== 1 || e.ctrlKey || e.metaKey || e.altKey || e.key === ' ') return
  const now = Date.now(); typed = (now - typedAt > 500 ? '' : typed) + e.key.toLowerCase(); typedAt = now
  const items = [...document.querySelectorAll('#tree [role="treeitem"]')], at = items.indexOf(document.activeElement)
  const from = at + (typed.length === 1 ? 1 : 0)
  const order = [...items.slice(from), ...items.slice(0, from)]
  const hit = order.find((x) => x.querySelector('.name').textContent.toLowerCase().startsWith(typed))
  if (hit) { e.preventDefault(); focusPath = hit.dataset.path; items.forEach((i) => (i.tabIndex = -1)); hit.tabIndex = 0; hit.focus() }
})
</script></body></html>
`

// ------------------------------------------------------------------------------
// 3. History A
// ------------------------------------------------------------------------------

const ENTRIES = [
    ['yesterday', '17:10', 'Took out 3 words', '<del>, Ruth does not</del>', 'Open questions', '<p>Is it worth grafting a second variety onto the Bramley? Marek thinks so<del>, Ruth does not</del>; the research in <a>Grafting methods</a> is less sure.</p>'],
    ['', '14:35', 'Added 26 words under “Open questions”', '<ins>Is it worth grafting a second variety onto the Bramley? Marek thinks so…</ins>', 'Open questions', '<p><ins>Is it worth grafting a second variety onto the Bramley? Marek thinks so, Ruth does not; the research in Grafting methods is less sure.</ins></p>'],
    ['', '11:20', 'Added “Tools and timing”', '<ins>Secateurs, cleaned and sharpened; the long-handled loppers…</ins>', 'Tools and timing', '<ul><li><ins>Secateurs, cleaned and sharpened</ins></li><li><ins>The long-handled loppers</ins></li><li><ins>A pruning saw for anything over 2 cm</ins></li></ul>'],
    ['', '09:50', 'A third → a quarter; added “The young trees”', 'a <del>third</del> <ins>quarter</ins>', 'Leaders', '<p>Take each leader back by a <del>third</del> <ins>quarter</ins>, to an outward-facing bud.</p>'],
    ['', '08:05', 'First saved: 5 headings, 64 words', '<ins>The orchard needs a proper winter prune this year…</ins>', 'Pruning plan, winter 2026', '<p><ins>The orchard needs a proper winter prune this year.</ins></p>'],
]
const history = `${head('Prototype: history A', `
.side { border-left: 1px solid var(--ezco-mde-divider); top: 0; bottom: 0; padding: 6px 0 0 8px; margin-left: -12px; width: 292px; }
.en { padding: 6px 8px; border-radius: var(--ezco-mde-row-radius); cursor: default; outline: none; }
.en:hover { background: var(--ezco-mde-context-menu-item-bg-hover); }
.en.is-current { background: var(--ezco-mde-row-current-bg); box-shadow: inset 3px 0 0 var(--ezco-mde-row-current-bar); }
.en:focus-visible { box-shadow: var(--ezco-mde-focus-ring) inset; }
.en.is-current:focus-visible { box-shadow: inset 3px 0 0 var(--ezco-mde-row-current-bar), var(--ezco-mde-focus-ring) inset; }
.en .line { display: flex; gap: 8px; font: 400 13px/18px var(--ezco-mde-chrome-font); }
.en .line .t { width: 38px; flex: none; color: var(--ezco-mde-ink-muted); font-size: 12px; }
.en .passage { font-size: 14px; line-height: 20px; margin: 2px 0 0 46px; color: var(--ezco-mde-ink-muted); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.banner { display: flex; align-items: center; gap: 10px; margin: 0 0 12px; padding: 8px 12px; border-radius: 8px; background: var(--ezco-mde-row-current-bg); font: 400 13px/18px var(--ezco-mde-chrome-font); }
.banner b { font-weight: 600; }
.btn:focus-visible { box-shadow: var(--ezco-mde-focus-ring); outline: none; }
.btn:hover { background: var(--ezco-mde-context-menu-item-bg-hover); }
.btn.primary:hover { background: var(--ezco-mde-accent-strong); filter: brightness(1.1); }
.note ins { text-decoration: underline 2px color-mix(in srgb, var(--ezco-mde-suggestion-color) 70%, transparent); text-underline-offset: 4px; background: color-mix(in srgb, var(--ezco-mde-suggestion-color) 10%, transparent); }
.note del { color: var(--ezco-mde-ink-muted); text-decoration: line-through 2px var(--ezco-mde-danger); }
.said { font: 400 13px/18px var(--ezco-mde-chrome-font); padding: 8px; color: var(--ezco-mde-ink-muted); }
/* Under 600px the list stands under the note, not over its text. */
@media (max-width: 599px) { .side { left: 0 !important; right: 0; width: auto !important; top: auto !important; height: 42%; border-left: 0; border-top: 1px solid var(--ezco-mde-divider); padding-top: 4px; overflow-y: auto; } .pane.has-side .note { right: 8px; bottom: 42%; overflow-y: auto; } }
@media (max-width: 760px) { .side { width: 240px; margin-left: 0; } .banner .ro { display: none; } .banner .btn { padding: 4px 6px; white-space: nowrap; } .banner { gap: 6px; flex-wrap: wrap; } }
`)}
<body><div class="win"><div class="head"><div class="panes-head"><div class="pane-head is-focused"><div style="height:28px;display:flex;align-items:center;padding:0 10px;border:1px solid var(--ezco-mde-divider);border-bottom:0;border-radius:6px 6px 0 0;margin-bottom:-1px;background:var(--ezco-mde-bg);font:400 13px/18px var(--ezco-mde-chrome-font)">Pruning plan</div></div></div>${toggle}</div>
<div class="body"><div class="pane has-side"><div class="gutter"></div><div class="note"><div class="notebody" tabindex="0" id="note"></div></div><div class="side" role="listbox" aria-label="History of the note" id="list"></div></div></div></div>
<script>
const ENTRIES = ${JSON.stringify(ENTRIES)}
const empty = new URLSearchParams(location.search).has('empty')
let sel = 0, shown = -1, said = ''
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;')
const NOTE = '<h2 data-g="H2" style="margin-top:8px">Open questions</h2><p data-g="¶">Is it worth grafting a second variety onto the Bramley? Marek thinks so; the research in <a>Grafting methods</a> is less sure.</p>'
function render(focusList) {
  const list = document.getElementById('list')
  if (empty) { list.innerHTML = '<div class="empty-line">No saved versions yet; one is kept each time the note is saved.</div>' } else {
    list.innerHTML = (said ? '<div class="said" role="status">' + esc(said) + '</div>' : '') + ENTRIES.map(([day, t, what, words], i) => '<div class="en' + (i === shown || (shown < 0 && i === sel) ? ' is-current' : '') + '" role="option" aria-selected="' + (i === sel) + '" tabindex="' + (i === sel ? 0 : -1) + '" data-i="' + i + '"><div class="line"><span class="t">' + t + '</span><span>' + esc(what) + '</span>' + (day ? '<span class="spacer"></span><span class="meta">' + day + '</span>' : '') + '</div>' + (words ? '<div class="passage">' + words + '</div>' : '') + '</div>').join('')
  }
  const note = document.getElementById('note')
  if (shown >= 0) {
    const [, t, what, , heading, body] = ENTRIES[shown]
    note.innerHTML = '<div class="banner" role="region" aria-label="A version shown"><span><b>Yesterday, ' + t + '</b><span class="ro"> · read only</span></span><span class="spacer"></span><button class="btn" data-act="undo">Undo this change</button><button class="btn primary" data-act="restore">Restore this version</button><span class="kbd">Esc</span></div><h2 data-g="H2" style="margin-top:8px">' + esc(heading) + '</h2>' + body
  } else note.innerHTML = NOTE
  if (focusList) list.querySelector('[tabindex="0"]')?.focus()
}
render()
// The keys: the list is one Tab stop; ↑↓ Home End move; Enter shows the
// entry (the note put aside, the banner over it); Tab reaches the banner's
// acts; Escape puts the entry away, Escape again goes back to the note.
document.getElementById('list').addEventListener('keydown', (e) => {
  if (empty) return
  // With an entry shown, the arrows show the next one: the banner always
  // names the row the ring is on.
  const move = (to) => { sel = to; if (shown >= 0) shown = sel; render(true) }
  if (e.key === 'ArrowDown') { e.preventDefault(); move(Math.min(sel + 1, ENTRIES.length - 1)) }
  else if (e.key === 'ArrowUp') { e.preventDefault(); move(Math.max(sel - 1, 0)) }
  else if (e.key === 'Home') { e.preventDefault(); move(0) }
  else if (e.key === 'End') { e.preventDefault(); move(ENTRIES.length - 1) }
  else if (e.key === 'Enter') { e.preventDefault(); shown = sel; render(true) }
  else if (e.key === 'Escape') { e.preventDefault(); if (shown >= 0) { shown = -1; render(true) } else document.getElementById('note').focus() }
  else if (e.key === 'Tab' && !e.shiftKey && shown >= 0) { e.preventDefault(); document.querySelector('.banner .btn').focus() }
})
document.getElementById('list').addEventListener('click', (e) => { const r = e.target.closest('.en'); if (!r) return; sel = shown = +r.dataset.i; render(true) })
document.getElementById('note').addEventListener('keydown', (e) => { if (e.key === 'Escape' && shown >= 0) { e.preventDefault(); shown = -1; render(true) } })
document.getElementById('note').addEventListener('click', (e) => { const b = e.target.closest('.btn'); if (!b) return; said = (b.dataset.act === 'restore' ? 'Restored the text of ' + ENTRIES[shown][1] + ': a new version (Ctrl Z takes it back).' : 'Undid the change of ' + ENTRIES[shown][1] + '.'); render() })
</script></body></html>
`

for (const [name, html] of Object.entries({ panebar, rail, history })) fs.writeFileSync(path.join(here, `${name}.html`), html)
console.log('wrote panebar.html rail.html history.html')
