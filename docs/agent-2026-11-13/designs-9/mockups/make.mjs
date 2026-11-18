// SPDX-License-Identifier: AGPL-3.0-only
// ==============================================================================
// The mock-ups: one static HTML file per alternative, in this directory
// ==============================================================================
//
// Each is the window as eznote draws it, with one pane redrawn in the
// proposed system (system.css on the app's tokens, tokens.css). The pane
// bar is pane bar A's in every mock-up, so the set reads as one design.
// render.mjs (in ../capture) shoots each at 1440 and 700, light and dark.
//
//   node make.mjs        writes <name>.html for every mock-up below
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { page, titleRow, tabs, tab, TABS_CSS, NOTE, pane, usualHead, glyph, chev, NF, esc } from './parts.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const MOCKS = {}
const mock = (name, title, css, body) => (MOCKS[name] = page({ title, css: TABS_CSS + css, body }))

// ------------------------------------------------------------------------------
// 1. The pane bar and the tab strip
// ------------------------------------------------------------------------------

// A: names, not paths. Eight tabs in two panes, as the current shot.
mock(
    'panebar-a',
    'Pane bar A: names, not paths',
    `.pane-head .tabs { padding-left: 0; }`,
    titleRow(
        [
            tabs([tab('Pruning plan'), tab('Inbox', { hover: true }), tab('Soil tests', { shown: true }), tab('Apples'), tab('Reading list')]),
            tabs([tab('Orchard map'), tab('Notes from Ruth', { shown: true }), tab('2026-11-17', { dir: 'journal' })]),
        ],
        0,
    ) +
        `<div class="body">${pane({ note: '<h1>Soil tests</h1><p>pH 6.4 by the gate, 6.9 under the walnut. Potassium low in the north bed.</p>' })}${pane({ note: '<h1>Notes from Ruth</h1>' + NOTE.short })}</div>`,
)

// B: one title a pane, the other tabs behind a count.
mock(
    'panebar-b',
    'Pane bar B: a title and a switcher',
    `.title { flex: 1; display: flex; align-items: center; justify-content: center; gap: 6px; height: 34px; font: 600 13px/18px var(--ezco-mde-chrome-font); color: var(--ezco-mde-fg); min-width: 0; }
.title .dir { font-weight: 400; color: var(--ezco-mde-ink-muted); }
.count { position: absolute; left: 0; top: 5px; height: 24px; display: inline-flex; align-items: center; gap: 6px; padding: 0 8px; border-radius: 5px; font: 400 12px/16px var(--ezco-mde-chrome-font); color: var(--ezco-mde-ink-muted); }
.count.is-hover { background: var(--ezco-mde-context-menu-item-bg-hover); color: var(--ezco-mde-fg); }
.pane-head { align-items: stretch; }
.pane-head.is-focused .title::after { content: ''; position: absolute; left: 50%; bottom: 0; width: 24px; margin-left: -12px; height: 2px; border-radius: 2px; background: var(--ezco-mde-accent); }
.menu { position: absolute; left: 80px; top: 36px; width: 260px; padding: 4px; background: var(--ezco-mde-context-menu-bg); border: 1px solid var(--ezco-mde-context-menu-border); border-radius: 8px; box-shadow: var(--ezco-mde-chrome-shadow); z-index: 5; }`,
    titleRow(
        [
            `<span class="count is-hover">${glyph(NF.columns)} 5 tabs</span><div class="title"><span class="dir">garden /</span> Soil tests</div>`,
            `<span class="count">${glyph(NF.columns)} 3 tabs</span><div class="title"><span class="dir">writing /</span> Notes from Ruth</div>`,
        ],
        0,
    ) +
        `<div class="menu">${[
            ['Pruning plan', 'garden', false],
            ['Inbox', '', false],
            ['Soil tests', 'garden', true],
            ['Apples', 'garden / varieties', false],
            ['Reading list', '', false],
        ]
            .map(([n, d, cur]) => `<div class="row${cur ? ' is-current' : ''}${n === 'Inbox' ? ' is-focus' : ''}"><span class="name">${esc(n)}</span><span class="spacer"></span><span class="meta">${esc(d)}</span></div>`)
            .join('')}<div class="row muted">${glyph(NF.plus)}<span class="name">New tab</span><span class="spacer"></span><span class="kbd">Ctrl T</span></div></div>` +
        `<div class="body">${pane({ note: '<h1>Soil tests</h1><p>pH 6.4 by the gate, 6.9 under the walnut. Potassium low in the north bed.</p>' })}${pane({ note: '<h1>Notes from Ruth</h1>' + NOTE.short })}</div>`,
)

// ------------------------------------------------------------------------------
// 2. The file tree
// ------------------------------------------------------------------------------

const TREE = [
    // [depth, kind, name, state]
    [0, 'dir-open', 'garden'],
    [1, 'dir', 'suppliers'],
    [1, 'dir-open', 'varieties'],
    [2, 'dir', 'heritage'],
    [2, 'note', 'Apples'],
    [2, 'note', 'Pears'],
    [2, 'note', 'Plums'],
    [1, 'note', 'Orchard map'],
    [1, 'note', 'Pruning plan', 'current'],
    [1, 'note', 'Soil tests', 'hover'],
    [1, 'file', 'orchard-map.svg'],
    [0, 'dir-open', 'journal'],
    [1, 'dir', '2026'],
    [0, 'dir', 'meetings'],
    [0, 'dir', 'people'],
    [0, 'dir', 'recipes'],
    [0, 'dir', 'templates'],
    [0, 'dir', 'writing'],
    [0, 'note', 'Inbox'],
    [0, 'note', 'Reading list'],
    [0, 'note', 'Scratch'],
]

const treeA = TREE.map(([depth, kind, name, state]) => {
    const isDir = kind.startsWith('dir')
    const lead = isDir ? chev(kind === 'dir-open') : kind === 'file' ? glyph(NF.image) : '<span class="chev"></span>'
    return `<div class="row compact${state === 'current' ? ' is-current' : ''}${state === 'hover' ? ' is-hover' : ''}" style="padding-left:${4 + depth * 16}px">${lead}<span class="name">${esc(name)}</span>${kind === 'file' ? '<span class="meta">svg</span>' : ''}</div>`
}).join('')

mock(
    'files-a',
    'File tree A: a dense list',
    `.rail .group + .group { margin-top: 12px; padding-top: 8px; border-top: 1px solid var(--ezco-mde-divider); }
.rail .row.compact .name { font-weight: 400; }`,
    usualHead() + `<div class="body">${pane({ rail: `<div class="group">${treeA}</div>`, railClass: 'surface keep', note: NOTE.top })}</div>`,
)

const treeB = [
    [0, 'dir-open', 'garden'],
    [1, 'note', 'Pruning plan', 'current', 'edited yesterday, 17:10 · 286 words'],
    [1, 'note', 'Orchard map', '', 'a doodle · 3 days ago'],
    [1, 'note', 'Soil tests', 'hover', 'pH 6.4 by the gate, 6.9 under the…'],
    [1, 'dir', 'suppliers'],
    [1, 'dir', 'varieties'],
    [0, 'dir', 'journal'],
    [0, 'dir', 'writing'],
    [0, 'note', 'Inbox', '', 'Ask Ruth about the ladder'],
    [0, 'note', 'Reading list', '', 'Bunyard, The Anatomy of Dessert'],
]
mock(
    'files-b',
    'File tree B: a calmer list with a line of each note',
    `.two { height: auto; min-height: 44px; flex-direction: column; align-items: stretch; justify-content: center; gap: 0; padding-top: 5px; padding-bottom: 5px; white-space: normal; }
.two .name { font-weight: 600; white-space: nowrap; }
.two .meta { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.rail.wide { width: 260px; }`,
    usualHead() +
        `<div class="body">${pane({
            rail: treeB
                .map(([depth, kind, name, state, line]) =>
                    kind.startsWith('dir')
                        ? `<div class="row" style="padding-left:${4 + depth * 14}px">${chev(kind === 'dir-open')}<span class="name">${esc(name)}</span></div>`
                        : `<div class="row two${state === 'current' ? ' is-current' : ''}${state === 'hover' ? ' is-hover' : ''}" style="padding-left:${24 + depth * 14}px"><span class="name">${esc(name)}</span><span class="meta">${esc(line)}</span></div>`,
                )
                .join(''),
            railClass: 'surface keep wide',
            note: NOTE.top,
        })}</div>`,
)

// ------------------------------------------------------------------------------
// 3. The outline
// ------------------------------------------------------------------------------

const HEADINGS = [
    [2, 'Before the first frost'],
    [3, 'The old Bramley', 'current'],
    [4, 'Leaders'],
    [5, 'Tip-bearers'],
    [6, 'Spur thinning on the north side'],
    [3, 'The hedge line', 'hover'],
    [2, 'The young trees'],
    [3, "Ashmead's Kernel"],
    [3, 'Blenheim Orange'],
    [2, 'Tools and timing'],
    [2, 'Open questions'],
]
// Three steps of indent at most: deeper levels stand at the third, a dot
// before them says they are deeper.
const outlineA = HEADINGS.map(([level, name, state]) => {
    const step = Math.min(level - 2, 2)
    const deeper = level > 4
    return `<div class="row${state === 'current' ? ' is-current' : ''}${state === 'hover' ? ' is-hover' : ''}${level > 2 ? ' muted' : ''}" style="padding-left:${8 + step * 12}px">${deeper ? '<span class="dot">·</span>' : ''}<span class="name">${esc(name)}</span></div>`
}).join('')
mock(
    'outline-a',
    'Outline A: a list in the chrome, the section in view marked',
    `.dot { color: var(--ezco-mde-ink-muted); margin-right: -4px; }
.row.is-current { color: var(--ezco-mde-fg); }`,
    usualHead() + `<div class="body">${pane({ rail: outlineA, railClass: 'surface', note: NOTE.bramley })}</div>`,
)

// B: a ruler of ticks at the note's edge; pointed at, the list opens over it.
const ticks = HEADINGS.map(([level, , state]) => `<div class="tick${state === 'current' ? ' is-current' : ''}" style="width:${22 - (level - 2) * 4}px"></div>`).join('')
mock(
    'outline-b',
    'Outline B: a ruler that opens when pointed at',
    `.ruler { position: absolute; left: 8px; top: 24px; display: flex; flex-direction: column; gap: 9px; align-items: flex-start; }
.tick { height: 2px; border-radius: 1px; background: var(--ezco-mde-ink-muted); opacity: 0.55; }
.tick.is-current { background: var(--ezco-mde-accent); opacity: 1; }
.pop { position: absolute; left: 8px; top: 12px; width: 240px; padding: 4px; background: var(--ezco-mde-context-menu-bg); border: 1px solid var(--ezco-mde-context-menu-border); border-radius: 8px; box-shadow: var(--ezco-mde-chrome-shadow); z-index: 3; }
.rail.thin { width: 40px; position: relative; overflow: visible; }
.pane { overflow: visible; }`,
    usualHead() +
        `<div class="body">${pane({
            rail: `<div class="ruler">${ticks}</div><div class="pop">${outlineA}</div>`,
            railClass: 'thin keep',
            note: NOTE.bramley,
        })}</div>`,
)

// ------------------------------------------------------------------------------
// 4. Links and backlinks
// ------------------------------------------------------------------------------

const BACK = [
    ['Inbox', '', 'Finish the <b>Pruning plan</b> before the frost'],
    ['Orchard map', 'garden', 'The <b>Pruning plan</b> follows this order.'],
    ['2026-11-17', 'journal / 2026', 'Started the <b>Pruning plan</b>; the Bramley first.'],
    ['Planting day, 17 November', 'meetings', 'Agreed to follow the <b>Pruning plan</b> for the shared trees.'],
    ['Notes from Ruth', 'writing', 'She read the <b>Pruning plan</b> and wants the ladder section first.'],
]
const switcher = (current) =>
    `<div class="switch">${['Outline', 'Files', 'Links'].map((n) => `<span class="${n === current ? 'on' : ''}">${n}${n === 'Links' ? ' <span class="n">5</span>' : ''}</span>`).join('')}</div>`
const SWITCH_CSS = `.switch { display: flex; gap: 2px; padding: 0 4px 8px; margin-bottom: 6px; border-bottom: 1px solid var(--ezco-mde-divider); }
.switch span { font: 400 12px/16px var(--ezco-mde-chrome-font); color: var(--ezco-mde-ink-muted); padding: 4px 8px; border-radius: 5px; }
.switch span.on { color: var(--ezco-mde-fg); background: var(--ezco-mde-bg); box-shadow: 0 0 0 1px var(--ezco-mde-divider); }
.switch .n { color: var(--ezco-mde-ink-muted); }`
mock(
    'links-a',
    'Links A: beside the note, each with its sentence',
    SWITCH_CSS +
        `.bl { padding: 6px 8px; border-radius: var(--ezco-mde-row-radius); }
.bl.is-hover { background: var(--ezco-mde-context-menu-item-bg-hover); }
.bl .top { display: flex; gap: 6px; align-items: baseline; font: 600 13px/18px var(--ezco-mde-chrome-font); }
.bl .top .meta { font-weight: 400; }
.bl .passage { font-size: 14px; line-height: 20px; color: var(--ezco-mde-ink-muted); margin-top: 2px; }
.bl .passage b { color: var(--ezco-mde-fg); font-weight: 600; }
.unwritten { margin-top: 8px; padding-top: 6px; border-top: 1px solid var(--ezco-mde-divider); }
.ring { width: 12px; height: 12px; border-radius: 50%; border: 1.5px dashed var(--ezco-mde-ink-muted); flex: none; margin: 0 2px; }`,
    usualHead() +
        `<div class="body">${pane({
            rail:
                switcher('Links') +
                BACK.map(([n, d, s], i) => `<div class="bl${i === 1 ? ' is-hover' : ''}"><div class="top"><span>${esc(n)}</span><span class="meta">${esc(d)}</span></div><div class="passage">${s}</div></div>`).join('') +
                `<div class="unwritten">${['Pruning tools', 'Ladder safety'].map((n, i) => `<div class="row${i === 0 ? ' is-focus' : ''}"><span class="ring"></span><span class="name">${n}</span><span class="spacer"></span><span class="meta">not written</span></div>`).join('')}</div>`,
            railClass: 'surface keep',
            note: NOTE.top,
        })}</div>`,
)

mock(
    'links-b',
    'Links B: one line under the note, opened',
    `.foot { margin-top: 40px; border-top: 1px solid var(--ezco-mde-divider); padding-top: 10px; font-family: var(--ezco-mde-chrome-font); }
.sum { display: flex; gap: 10px; align-items: center; font: 400 13px/18px var(--ezco-mde-chrome-font); color: var(--ezco-mde-ink-muted); }
.sum b { color: var(--ezco-mde-fg); font-weight: 600; }
.cols { display: grid; grid-template-columns: 1fr 1fr; gap: 2px 16px; margin-top: 8px; }
.cols .row { height: auto; min-height: 28px; flex-direction: column; align-items: flex-start; gap: 0; padding-top: 4px; padding-bottom: 4px; white-space: normal; }
.cols .passage { font-size: 14px; line-height: 20px; color: var(--ezco-mde-ink-muted); }
.cols .passage b { color: var(--ezco-mde-fg); font-weight: 600; }
.nw { margin-top: 6px; font: 400 13px/18px var(--ezco-mde-chrome-font); color: var(--ezco-mde-ink-muted); }
.nw a { color: var(--ezco-mde-accent-ink); text-decoration: underline dotted; text-underline-offset: 3px; }`,
    usualHead() +
        `<div class="body">${pane({
            rail: '',
            note:
                NOTE.end +
                `<div class="foot"><div class="sum">${chev(true)}<span><b>Linked from 5 notes</b></span><span>·</span><span>2 links lead nowhere yet</span></div>
<div class="cols">${BACK.map(([n, d, s], i) => `<div class="row${i === 0 ? ' is-hover' : ''}"><span class="name">${esc(n)} <span class="meta">${esc(d)}</span></span><span class="passage">${s}</span></div>`).join('')}</div>
<div class="nw">Not written yet: <a>Pruning tools</a>, <a>Ladder safety</a></div></div>`,
        })}</div>`,
)

// ------------------------------------------------------------------------------
// 5. Comments
// ------------------------------------------------------------------------------

const CARD_CSS = `.card { padding: 10px 12px; border-radius: 8px; border: 1px solid var(--ezco-mde-divider); background: var(--ezco-mde-bg); }
.card + .card { margin-top: 12px; }
.card.is-open { box-shadow: var(--ezco-mde-bubble-shadow); border-color: color-mix(in srgb, var(--ezco-mde-comment-color) 55%, var(--ezco-mde-divider)); }
.by { display: flex; align-items: baseline; gap: 6px; font: 600 13px/18px var(--ezco-mde-chrome-font); }
.by .meta { font-weight: 400; }
.say { font-family: var(--ezco-mde-font); font-size: 16px; line-height: 24px; margin-top: 2px; }
.reply { margin-top: 10px; padding-left: 10px; border-left: 2px solid var(--ezco-mde-divider); }
.chips { display: flex; gap: 6px; margin-top: 8px; }
.chip { font: 400 12px/16px var(--ezco-mde-chrome-font); padding: 2px 7px; border-radius: 10px; background: var(--ezco-mde-context-menu-item-bg-hover); color: var(--ezco-mde-fg); }
.chip.add { color: var(--ezco-mde-ink-muted); }
.fold { margin-left: auto; color: var(--ezco-mde-ink-muted); }
.quote { font-family: var(--ezco-mde-font); font-style: italic; font-size: 14px; line-height: 20px; color: var(--ezco-mde-ink-muted); border-left: 2px solid var(--ezco-mde-comment-color); padding-left: 8px; margin: 4px 0 2px; }`
mock(
    'comments-a',
    'Comments A: quieter cards at their text',
    CARD_CSS,
    usualHead() +
        `<div class="body">${pane({
            rail: '',
            note: NOTE.bramley,
            side: `<div style="height:178px"></div>
<div class="card is-open"><div class="by">Ruth <span class="meta">21 h</span><span class="fold">${chev(true)}</span></div>
<div class="say">A third feels like a lot for a tree this old. Could we do a quarter this year and the rest next winter?</div>
<div class="reply"><div class="by">Theo <span class="meta">20 h</span></div><div class="say">Good idea. A quarter this year, and we look again in February.</div><div class="chips"><span class="chip">👍 2</span><span class="chip add">${glyph(NF.smile)}</span></div></div></div>
<div style="height:250px"></div>
<div class="card"><div class="by">Marek <span class="meta">16 h</span><span class="fold">${chev(false)}</span></div><div class="quote">Vigorous and triploid</div><div class="say">It is triploid, so the pollinators have to flower at the same time.</div><div class="chips"><span class="chip">👍 1</span></div></div>`,
        })}</div>`,
)

mock(
    'comments-b',
    'Comments B: one list of threads beside the note',
    `.th { padding: 8px; border-radius: var(--ezco-mde-row-radius); }
.th + .th { margin-top: 2px; }
.th.is-current { background: var(--ezco-mde-row-current-bg); box-shadow: inset 2px 0 0 var(--ezco-mde-comment-color); }
.th.is-hover { background: var(--ezco-mde-context-menu-item-bg-hover); }
.th .first { font-family: var(--ezco-mde-font); font-size: 15px; line-height: 22px; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.th .about { font: 400 12px/16px var(--ezco-mde-chrome-font); color: var(--ezco-mde-ink-muted); margin-top: 3px; }
.th .about b { font-weight: 600; color: var(--ezco-mde-fg); }
.resolved { opacity: 0.7; }
.filter { display: flex; gap: 2px; margin: 4px 0 10px; }
.filter span { font: 400 12px/16px var(--ezco-mde-chrome-font); padding: 4px 8px; border-radius: 5px; color: var(--ezco-mde-ink-muted); }
.filter span.on { color: var(--ezco-mde-fg); box-shadow: 0 0 0 1px var(--ezco-mde-divider); }`,
    usualHead() +
        `<div class="body">${pane({
            rail: '',
            note: NOTE.bramley,
            side: `<div class="filter"><span class="on">Open 2</span><span>Resolved 1</span><span>All notes</span></div>
<div class="th is-current"><div class="first">A third feels like a lot for a tree this old. Could we do a quarter this year and the rest next winter?</div><div class="about"><b>Ruth</b> on “Take each leader back…” · 21 h · 1 reply · 👍 2</div></div>
<div class="th is-hover"><div class="first">It is triploid, so the pollinators have to flower at the same time. Worth checking the group.</div><div class="about"><b>Marek</b> on “Vigorous and triploid” · 16 h · 👍 1</div></div>`,
        })}</div>`,
)

// ------------------------------------------------------------------------------
// 6. History
// ------------------------------------------------------------------------------

const ENTRIES = [
    ['17:10', 'Took out 3 words', '<del>, Ruth does not</del>'],
    ['14:35', 'Added 26 words under “Open questions”', '<ins>Is it worth grafting a second variety onto the Bramley? Marek thinks so…</ins>', 'shown'],
    ['11:20', 'Added “Tools and timing”', '<ins>Secateurs, cleaned and sharpened; the long-handled loppers…</ins>'],
    ['09:50', 'Added “The young trees”; a third → a quarter', 'a <del>third</del> <ins>quarter</ins>'],
    ['08:05', 'Created the note', ''],
]
const BANNER_CSS = `.banner { display: flex; align-items: center; gap: 10px; margin: 0 0 12px; padding: 8px 12px; border-radius: 8px; background: var(--ezco-mde-row-current-bg); font: 400 13px/18px var(--ezco-mde-chrome-font); }
.banner b { font-weight: 600; }
.banner .spacer { flex: 1; }
.note .changed { background: color-mix(in srgb, var(--ezco-mde-suggestion-color) 12%, transparent); box-shadow: -3px 0 0 var(--ezco-mde-suggestion-color); }`
const shownNote = `<div class="banner">${glyph(NF.history)}<span><b>Yesterday, 14:35</b> · read only</span><span class="spacer"></span><button class="btn">Undo this change</button><button class="btn primary">Restore this version</button><span class="kbd">Esc</span></div>${NOTE.end.replace('<h2>Open questions</h2>', '<div class="changed"><h2 style="margin-top:24px">Open questions</h2>').replace('is less sure.</p>', 'is less sure.</p></div>')}`
mock(
    'history-a',
    'History A: a day of rows, the shown version framed over the note',
    BANNER_CSS +
        `.day { font: 600 12px/16px var(--ezco-mde-chrome-font); color: var(--ezco-mde-ink-muted); padding: 6px 8px 4px; }
.en { padding: 6px 8px; border-radius: var(--ezco-mde-row-radius); }
.en.is-current { background: var(--ezco-mde-row-current-bg); box-shadow: inset 2px 0 0 var(--ezco-mde-accent); }
.en .line { display: flex; gap: 8px; font: 400 13px/18px var(--ezco-mde-chrome-font); }
.en .line .meta { width: 38px; flex: none; }
.en .passage { font-size: 14px; line-height: 20px; margin: 2px 0 0 46px; color: var(--ezco-mde-ink-muted); }`,
    usualHead() +
        `<div class="body">${pane({
            rail: '',
            note: shownNote,
            side: `<div class="day">Yesterday, 17 November · 5 versions</div>${ENTRIES.map(([t, what, words, s]) => `<div class="en${s === 'shown' ? ' is-current is-focus' : ''}"><div class="line"><span class="meta">${t}</span><span>${esc(what)}</span></div>${words ? `<div class="passage">${words}</div>` : ''}</div>`).join('')}`,
        })}</div>`,
)

const stops = ENTRIES.slice().reverse()
mock(
    'history-b',
    'History B: a scrubber over the note',
    BANNER_CSS +
        `.scrub { display: flex; align-items: center; gap: 12px; margin: 0 0 14px; padding: 8px 12px; border: 1px solid var(--ezco-mde-divider); border-radius: 8px; font: 400 12px/16px var(--ezco-mde-chrome-font); color: var(--ezco-mde-ink-muted); }
.track { position: relative; flex: 1; height: 28px; }
.track::before { content: ''; position: absolute; left: 0; right: 0; top: 13px; height: 2px; background: var(--ezco-mde-divider); }
.stop { position: absolute; top: 8px; width: 12px; height: 12px; margin-left: -6px; border-radius: 50%; background: var(--ezco-mde-bg); border: 2px solid var(--ezco-mde-ink-muted); }
.stop.on { border-color: var(--ezco-mde-accent); background: var(--ezco-mde-accent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--ezco-mde-accent) 30%, transparent); }
.stop .t { position: absolute; top: 14px; left: 50%; transform: translateX(-50%); white-space: nowrap; }
.scrub .now { color: var(--ezco-mde-fg); font-weight: 600; }`,
    usualHead() +
        `<div class="body">${pane({
            rail: '',
            note:
                `<div class="scrub">${glyph(NF.history)}<span>17 Nov</span><div class="track">${stops.map(([t, , , s], i) => `<span class="stop${s === 'shown' ? ' on' : ''}" style="left:${4 + (i / (stops.length - 1)) * 92}%"><span class="t">${t}</span></span>`).join('')}</div><span class="now">now</span></div>` +
                `<div class="banner"><span><b>14:35</b> · Added 26 words under “Open questions”</span><span class="spacer"></span><button class="btn">Undo this change</button><button class="btn primary">Restore</button><span class="kbd">← →</span></div>` +
                NOTE.end.replace('<h2>Open questions</h2>', '<div class="changed"><h2 style="margin-top:24px">Open questions</h2>').replace('is less sure.</p>', 'is less sure.</p></div>'),
        })}</div>`,
)

// ------------------------------------------------------------------------------
// The system page's two ways to tell the rail's panes apart
// ------------------------------------------------------------------------------

const outlineRows = outlineA
mock(
    'rail-switcher',
    'The rail with a single switcher',
    SWITCH_CSS,
    usualHead() + `<div class="body">${pane({ rail: switcher('Outline') + outlineRows, railClass: 'surface keep', note: NOTE.bramley })}</div>`,
)
mock(
    'rail-icons',
    'The rail with a column of icons',
    `.icons { width: 40px; flex: none; display: flex; flex-direction: column; align-items: center; gap: 4px; padding-top: 8px; border-right: 1px solid var(--ezco-mde-divider); background: var(--ezco-mde-rail-bg); }
.icons span { width: 30px; height: 30px; display: flex; align-items: center; justify-content: center; border-radius: 6px; font-family: var(--cm-icon-font-family); font-size: 16px; color: var(--ezco-mde-ink-muted); position: relative; }
.icons span.on { color: var(--ezco-mde-fg); background: var(--ezco-mde-bg); box-shadow: 0 0 0 1px var(--ezco-mde-divider); }
.icons span.on::before { content: ''; position: absolute; left: -5px; top: 7px; bottom: 7px; width: 2px; border-radius: 1px; background: var(--ezco-mde-accent); }
.icons .tip { position: absolute; left: 36px; top: 4px; width: auto; height: auto; padding: 3px 8px; border-radius: 5px; background: var(--ezco-mde-context-menu-bg); box-shadow: var(--ezco-mde-chrome-shadow); font: 400 12px/16px var(--ezco-mde-chrome-font); color: var(--ezco-mde-fg); white-space: nowrap; z-index: 4; }
.pane { justify-content: flex-start; }`,
    usualHead() +
        `<div class="body"><div class="icons"><span class="on">${NF.list}</span><span>${NF.sitemap}<span class="tip">Files  Ctrl Shift E</span></span><span>${NF.link}</span><span style="margin-top:auto;margin-bottom:10px">${NF.comment}</span></div>${pane({ rail: outlineRows, railClass: 'surface keep', note: NOTE.bramley })}</div>`,
)

for (const [name, html] of Object.entries(MOCKS)) fs.writeFileSync(path.join(here, `${name}.html`), html)
console.log('wrote', Object.keys(MOCKS).length, 'mock-ups:', Object.keys(MOCKS).join(' '))
