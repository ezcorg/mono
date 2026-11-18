// SPDX-License-Identifier: AGPL-3.0-only
// ==============================================================================
// Three more panes as working prototypes (the third round)
// ==============================================================================
//
// Like make.mjs's: one HTML file each, a little script, the app's tokens and
// the system; real hover and focus, the proposal's keys. capture/proto2.mjs
// walks each by the keys and shoots it; the page shows the walk's log.
//
//   comments.html   comments A: quieter cards at their text
//   links.html      links B: one line under the note, a control that opens
//   menus.html      the selection and block menus, pointer and keys apart
//
// `?dark`, `?empty`; links also `?many` (forty).
//
//   node make2.mjs
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))

const head = (title, css) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${title}</title>
<link rel="stylesheet" href="../mockups/tokens.css"><link rel="stylesheet" href="../mockups/frame.css"><link rel="stylesheet" href="../mockups/system.css">
<style>
body { overflow: hidden; }
:focus { outline: none; }
.notebody { outline: none; }
.btn:focus-visible { box-shadow: var(--ezco-mde-focus-ring); outline: none; }
${css}
</style>
<script>
  if (new URLSearchParams(location.search).has('dark')) document.documentElement.dataset.theme = 'dark'
</script></head>`
const tabRow = (name) => `<div class="head"><div class="panes-head"><div class="pane-head is-focused"><div style="height:28px;display:flex;align-items:center;padding:0 10px;border:1px solid var(--ezco-mde-divider);border-bottom:0;border-radius:6px 6px 0 0;margin-bottom:-1px;background:var(--ezco-mde-bg);font:400 13px/18px var(--ezco-mde-chrome-font)">${name}</div></div></div><div class="toggle"><span>☀</span><span>◐</span><b>☾</b></div></div>`
/** The status line a prototype says its last act in (read by the walk). */
const status = `<div id="said" role="status" style="position:fixed;left:12px;bottom:8px;font:400 12px/16px var(--ezco-mde-chrome-font);color:var(--ezco-mde-ink-muted)"></div>`

// ------------------------------------------------------------------------------
// 1. Comments A
// ------------------------------------------------------------------------------

const THREADS = [
    { id: 'leader', on: 'Take each leader back', by: 'Ruth', at: '21 h', text: 'A third feels like a lot for a tree this old. Could we do a quarter this year and the rest next winter?', replies: [['Theo', '20 h', 'Good idea. A quarter this year, and we look again in February.']], reactions: { '👍': 2 } },
    { id: 'triploid', on: 'Vigorous and triploid', by: 'Marek', at: '16 h', text: 'It is triploid, so the pollinators have to flower at the same time. Worth checking the group.', replies: [], reactions: { '👍': 1 } },
    { id: 'hedge', on: 'Cut the hawthorn back', by: 'Ines', at: '2 d', text: 'Done on Saturday, before the rain.', replies: [], reactions: {}, resolved: 'Resolved by Theo, 1 d' },
    {
        id: 'young', on: 'Formative pruning only', by: 'Ruth', at: '3 d', text: 'Three or four main branches: which three on the Blenheim?',
        replies: [['Marek', '3 d', 'The two lowest and the one facing south.'], ['Ruth', '3 d', 'The south one crosses the path.'], ['Theo', '2 d', 'Then the west one instead.'], ['Marek', '2 d', 'West is shaded by the walnut.'], ['Ines', '2 d', 'Prune the walnut, then.'], ['Theo', '1 d', 'Agreed: west, and the walnut in March.']],
        reactions: { '👍': 3 },
    },
    { id: 'gone', on: 'words taken out', by: 'Ruth', at: '4 d', text: 'Use the platform ladder, not this one.', replies: [], reactions: {}, orphan: 'the ladder against the wall' },
]

const comments = `${head('Prototype: comments A', `
.note mark { cursor: pointer; }
.note mark.is-open { background: var(--ezco-mde-comment-highlight-strong); }
.note mark.is-resolved { background: transparent; text-decoration: underline 1px dotted var(--ezco-mde-ink-muted); text-underline-offset: 4px; }
.cols { position: absolute; left: 1140px; top: 0; width: 290px; padding-right: 10px; height: calc(100vh - 36px); overflow-y: auto; overflow-x: hidden; }
.card { position: absolute; left: 0; width: 280px; padding: 10px 12px; border-radius: 8px; border: 1px solid var(--ezco-mde-divider); background: var(--ezco-mde-bg); font-family: var(--ezco-mde-chrome-font); outline: none; transition: top var(--ezco-mde-motion); }
.card:hover { border-color: color-mix(in srgb, var(--ezco-mde-fg) 25%, var(--ezco-mde-divider)); }
.card:focus-visible { box-shadow: var(--ezco-mde-focus-ring); }
.card.is-open { box-shadow: var(--ezco-mde-bubble-shadow); border-color: color-mix(in srgb, var(--ezco-mde-comment-color) 60%, var(--ezco-mde-divider)); z-index: 2; }
.card.is-open:focus-visible { box-shadow: var(--ezco-mde-bubble-shadow), var(--ezco-mde-focus-ring); }
.card.is-resolved:not(.is-open) { background: var(--ezco-mde-comment-resolved); }
.card.is-resolved:not(.is-open) .say { color: var(--ezco-mde-ink-muted); }
.by { display: flex; align-items: baseline; gap: 6px; font: 600 13px/18px var(--ezco-mde-chrome-font); }
.by .meta { font-weight: 400; }
.say { font-family: var(--ezco-mde-font); font-size: 15px; line-height: 22px; margin-top: 2px; overflow-wrap: anywhere; }
.quote { font-family: var(--ezco-mde-font); font-style: italic; font-size: 14px; line-height: 20px; color: var(--ezco-mde-ink-muted); border-left: 2px solid var(--ezco-mde-comment-color); padding-left: 8px; margin: 4px 0; }
.gone { font: 400 12px/16px var(--ezco-mde-chrome-font); color: var(--ezco-mde-ink-muted); margin-top: 2px; }
.sum { font: 400 12px/16px var(--ezco-mde-chrome-font); color: var(--ezco-mde-ink-muted); margin-top: 6px; }
.replies { margin-top: 8px; padding-left: 10px; border-left: 2px solid var(--ezco-mde-divider); display: flex; flex-direction: column; gap: 8px; }
.chips { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
.chip { font: 400 12px/16px var(--ezco-mde-chrome-font); padding: 2px 8px; border-radius: 10px; border: 1px solid transparent; background: var(--ezco-mde-context-menu-item-bg-hover); color: var(--ezco-mde-fg); }
.chip.mine { border-color: var(--ezco-mde-focus-color); }
.chip:hover { border-color: var(--ezco-mde-divider); }
.chip:focus-visible, .more:focus-visible { box-shadow: var(--ezco-mde-focus-ring); outline: none; }
.more { border: 0; background: none; padding: 0; font: 400 12px/16px var(--ezco-mde-chrome-font); color: var(--ezco-mde-accent-ink); text-align: left; }
.reply { margin-top: 10px; display: flex; flex-direction: column; gap: 6px; }
.reply textarea { font: 400 14px/20px var(--ezco-mde-font); color: var(--ezco-mde-fg); background: var(--ezco-mde-bg); border: 1px solid var(--ezco-mde-divider); border-radius: 6px; padding: 6px 8px; resize: none; height: 56px; }
.reply textarea:focus-visible { outline: none; box-shadow: var(--ezco-mde-focus-ring); border-color: transparent; }
.acts { display: flex; gap: 6px; align-items: center; }
.acts .hint { font: 400 11px/14px var(--ezco-mde-chrome-font); color: var(--ezco-mde-ink-muted); margin-left: auto; }
.card:not(.is-open) .open-only { display: none; }
.cols .empty-line { position: absolute; top: 8px; }
@media (max-width: 760px) { .cols { left: auto; right: 8px; width: 232px; } .card { width: 232px; } .pane .note { right: 248px; } }
/* Under 600px a card stands under its paragraph, in the note's flow. */
@media (max-width: 599px) { .cols { position: static; width: auto; height: auto; } .pane .note { right: 8px; overflow-y: auto; bottom: 0; } .card { position: static; width: auto; margin: 8px 0 4px; } .cols:empty { display: none; } }
`)}
<body><div class="win">${tabRow('Pruning plan')}
<div class="body"><div class="pane"><div class="gutter"></div><div class="note"><div class="notebody" tabindex="0" id="note"></div></div><div class="cols" id="cols" role="list" aria-label="Comments"></div></div></div></div>${status}
<script>
const empty = new URLSearchParams(location.search).has('empty')
const T = empty ? [] : ${JSON.stringify(THREADS)}
const NOTE = [
  ['h3', 'The old Bramley'],
  ['p', 'The Bramley by the gate carries most of the crop and most of the trouble.'],
  ['h4', 'Leaders'],
  ['p', '<m leader>Take each leader back by a third</m>, to an outward-facing bud.'],
  ['h3', 'Blenheim Orange'],
  ['p', '<m triploid>Vigorous and triploid</m>; it needs room, and a pollinator either side.'],
  ['h3', 'The hedge line'],
  ['p', '<m hedge>Cut the hawthorn back</m> before the birds start nesting in March.'],
  ['h2', 'The young trees'],
  ['p', '<m young>Formative pruning only</m>: an open centre, three or four main branches.'],
]
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;')
const said = (t) => (document.getElementById('said').textContent = t)
let open = null, at = 0, showAll = new Set()
const mine = new Map()
const note = document.getElementById('note'), cols = document.getElementById('cols')
function renderNote() {
  note.innerHTML = NOTE.map(([tag, html]) => '<' + tag + ' data-g="' + (tag === 'p' ? '¶' : tag.toUpperCase()) + '">' + html.replace(/<m (\\w+)>(.*?)<\\/m>/g, (_, id, t) => empty ? t : '<mark data-t="' + id + '" class="' + (T.find((x) => x.id === id)?.resolved ? 'is-resolved' : '') + (open === id ? ' is-open' : '') + '">' + t + '</mark>') + '</' + tag + '>').join('')
}
function cardHtml(t, i) {
  const isOpen = open === t.id
  const reps = t.replies
  const hidden = isOpen && reps.length > 3 && !showAll.has(t.id) ? reps.length - 2 : 0
  const shown = isOpen ? reps.slice(hidden) : []
  const r = Object.entries(t.reactions).map(([e, n]) => '<button class="chip' + (mine.get(t.id + e) ? ' mine' : '') + '" tabindex="' + (isOpen ? 0 : -1) + '" data-e="' + e + '" aria-pressed="' + !!mine.get(t.id + e) + '">' + e + ' ' + (n + (mine.get(t.id + e) ? 1 : 0)) + '</button>').join('')
  return '<article class="card' + (isOpen ? ' is-open' : '') + (t.resolved ? ' is-resolved' : '') + '" role="listitem" tabindex="' + (i === at ? 0 : -1) + '" data-t="' + t.id + '" aria-expanded="' + isOpen + '" aria-label="' + t.by + ' on “' + t.on + '”' + (t.resolved ? ', resolved' : '') + (isOpen ? ', open' : '') + '">'
    + '<div class="by">' + t.by + ' <span class="meta">' + t.at + '</span>' + (t.resolved ? '<span class="meta" style="margin-left:auto">resolved</span>' : '') + '</div>'
    + (t.orphan ? '<div class="quote">' + esc(t.orphan) + '</div><div class="gone">These words were taken out of the note.</div>' : '')
    + '<div class="say">' + esc(t.text) + '</div>'
    + (!isOpen ? '<div class="sum">' + [reps.length ? reps.length + (reps.length === 1 ? ' reply' : ' replies') : '', ...Object.entries(t.reactions).map(([e, n]) => e + ' ' + n), t.resolved ? t.resolved : ''].filter(Boolean).join(' · ') + '</div>' : '')
    + (isOpen ? (hidden ? '<button class="more open-only" data-more="1" style="margin-top:8px">Show ' + hidden + ' earlier replies</button>' : '')
      + (shown.length ? '<div class="replies">' + shown.map(([b, a, x]) => '<div><div class="by">' + b + ' <span class="meta">' + a + '</span></div><div class="say">' + esc(x) + '</div></div>').join('') + '</div>' : '')
      + '<div class="chips">' + r + '<button class="chip" tabindex="0" data-e="+" aria-label="Add a reaction">+ 👍</button></div>'
      + '<div class="reply open-only"><textarea aria-label="Reply" placeholder="Reply (R)"></textarea><div class="acts"><button class="btn primary" data-send="1">Reply</button><button class="btn" data-resolve="1">' + (t.resolved ? 'Reopen' : 'Resolve') + '</button><span class="hint">Ctrl Enter · Esc</span></div></div>' : '')
    + '</article>'
}
// Cards stand level with their words; one that would overlap the card above
// moves down; one whose words are gone goes last, under the others.
function layout() {
  if (innerWidth < 600) {
    for (const t of T) { const c = cols.querySelector('[data-t="' + t.id + '"]'), m = note.querySelector('mark[data-t="' + t.id + '"]'); if (c) (m ? m.closest('p') : note).after(c) }
    return
  }
  let floor = 0
  for (const c of [...document.querySelectorAll('.card')]) {
    if (c.parentElement !== cols) cols.appendChild(c)
    const m = note.querySelector('mark[data-t="' + c.dataset.t + '"]')
    const want = m ? m.getBoundingClientRect().top - cols.getBoundingClientRect().top - 10 : floor + 24
    const top = Math.max(want, floor)
    c.style.top = top + 'px'
    floor = top + c.offsetHeight + 10
  }
}
function render(focus) {
  renderNote()
  document.querySelectorAll('.card').forEach((c) => c.remove())
  cols.innerHTML = T.length ? T.map(cardHtml).join('') : '<div class="empty-line">No comments. Select words and press <b>Ctrl Alt M</b> to start one.</div>'
  layout()
  if (focus === 'card') document.querySelector('.card[data-t="' + T[at].id + '"]')?.focus()
  else if (focus === 'reply') document.querySelector('.card.is-open textarea')?.focus()
}
addEventListener('resize', () => render(document.activeElement?.closest?.('.card') ? 'card' : null))
render()
const cardOf = (el) => el.closest?.('.card')
const indexOf = (c) => T.findIndex((t) => t.id === c.dataset.t)
// The keys: the list is one Tab stop (the card last visited). ↑/↓ the
// threads, Home/End; Enter opens or closes one; R replies; inside an open
// thread Tab goes through its controls; Escape goes out one level: the
// field to its card, an open card closed, the list to the note.
document.addEventListener('keydown', (e) => {
  const c = cardOf(e.target); if (!c) return
  const onCard = e.target === c
  const i = indexOf(c)
  if (onCard && (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End')) {
    e.preventDefault()
    at = e.key === 'Home' ? 0 : e.key === 'End' ? T.length - 1 : Math.max(0, Math.min(T.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))
    render('card'); document.querySelector('.card[data-t="' + T[at].id + '"]').scrollIntoView({ block: 'nearest' })
  } else if (onCard && e.key === 'Enter') { e.preventDefault(); at = i; open = open === T[i].id ? null : T[i].id; render('card'); said(open ? 'Opened ' + T[i].by + '\\'s thread' : 'Closed it') }
  else if (onCard && (e.key === 'r' || e.key === 'R') && !e.ctrlKey && !e.metaKey) { e.preventDefault(); at = i; open = T[i].id; render('reply') }
  else if (e.key === 'Escape') {
    e.preventDefault(); at = i
    if (!onCard) render('card')
    else if (open === T[i].id) { open = null; render('card') }
    else { note.focus(); said('Back in the note') }
  } else if (e.target.tagName === 'TEXTAREA' && e.key === 'Enter' && e.ctrlKey) { e.preventDefault(); send(i, e.target.value) }
})
function send(i, text) {
  if (!text.trim()) return
  T[i].replies.push(['You', 'now', text.trim()]); showAll.add(T[i].id); render('card'); said('Replied to ' + T[i].by)
}
document.addEventListener('click', (e) => {
  const m = e.target.closest('mark[data-t]')
  if (m) { at = T.findIndex((t) => t.id === m.dataset.t); open = T[at].id; render('card'); return }
  const c = cardOf(e.target); if (!c) return
  const i = indexOf(c); at = i
  const chip = e.target.closest('.chip')
  if (chip) { const k = T[i].id + (chip.dataset.e === '+' ? '👍' : chip.dataset.e); mine.set(k, !mine.get(k)); if (chip.dataset.e === '+' && !T[i].reactions['👍']) T[i].reactions['👍'] = 0; render(); document.querySelector('.card[data-t="' + T[i].id + '"] .chip[data-e="' + chip.dataset.e + '"]')?.focus(); said('Reaction ' + (mine.get(k) ? 'added' : 'taken back')); return }
  if (e.target.closest('[data-more]')) { showAll.add(T[i].id); render(); document.querySelector('.card.is-open .chip')?.focus(); said('Showed every reply'); return }
  if (e.target.closest('[data-send]')) { send(i, c.querySelector('textarea').value); return }
  if (e.target.closest('[data-resolve]')) { T[i].resolved = T[i].resolved ? null : 'Resolved by you, now'; render('card'); said(T[i].resolved ? 'Resolved' : 'Reopened'); return }
  if (!e.target.closest('button, textarea')) { if (open !== T[i].id) open = T[i].id; render('card') }
})
</script></body></html>
`

fs.writeFileSync(path.join(here, 'comments.html'), comments)
console.log('wrote comments.html')
