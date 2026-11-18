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
    `.pane-head .tabs { padding-left: 0; }
@media (max-width: 760px) { .strip > .tab:not(.is-shown) { display: none; } .more { display: inline-flex; } .strip { mask-image: none; } }`,
    titleRow(
        [
            tabs([tab('Pruning plan'), tab('Inbox'), tab('Soil tests', { shown: true }), tab('Apples'), tab('Reading list')]),
            tabs([tab('Orchard map'), tab('Notes from Ruth', { shown: true }), tab('2026-11-17', { dir: 'journal' })]),
        ],
        0,
    ) +
        `<div class="body">${pane({ split: true, note: '<h1 data-g="H1">Soil tests</h1><p data-g="¶">pH 6.4 by the gate, 6.9 under the walnut. Potassium low in the north bed.</p>' })}${pane({ split: true, note: '<h1 data-g="H1">Notes from Ruth</h1>' + NOTE.short })}</div>`,
)

// B: one title a pane, the other tabs behind a count.
mock(
    'panebar-b',
    'Pane bar B: a title and a switcher',
    `.title { flex: 1; display: flex; align-items: center; justify-content: center; gap: 6px; height: 34px; padding-left: 76px; white-space: nowrap; overflow: hidden; font: 600 13px/18px var(--ezco-mde-chrome-font); color: var(--ezco-mde-fg); min-width: 0; }
.title .dir { font-weight: 400; color: var(--ezco-mde-ink-muted); }
.pane-head:first-child .count { left: 8px; }
.count { position: absolute; left: 8px; top: 5px; height: 24px; display: inline-flex; align-items: center; gap: 6px; padding: 0 8px; border-radius: 5px; font: 400 12px/16px var(--ezco-mde-chrome-font); color: var(--ezco-mde-ink-muted); }
.count.is-open { background: var(--ezco-mde-context-menu-item-bg-hover); color: var(--ezco-mde-fg); }
.pane-head { align-items: stretch; }
.pane-head.is-focused .title::after { content: ''; position: absolute; left: 50%; bottom: 0; width: 24px; margin-left: -12px; height: 2px; border-radius: 2px; background: var(--ezco-mde-accent); }
.menu { position: absolute; left: 8px; top: 36px; width: 260px; padding: 4px; background: var(--ezco-mde-context-menu-bg); border: 1px solid var(--ezco-mde-context-menu-border); border-radius: 8px; box-shadow: var(--ezco-mde-chrome-shadow); z-index: 5; }`,
    titleRow(
        [
            `<span class="count is-open">${glyph(NF.columns)} 5 tabs</span><div class="title"><span class="dir">garden /</span> Soil tests</div>`,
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
            .map(([n, d, cur]) => `<div class="row${cur ? ' is-current' : ''}"><span class="name">${esc(n)}</span><span class="spacer"></span><span class="meta">${esc(d)}</span></div>`)
            .join('')}<div class="row muted">${glyph(NF.plus)}<span class="name">New tab</span><span class="spacer"></span><span class="kbd">Ctrl T</span></div></div>` +
        `<div class="body">${pane({ split: true, note: '<h1 data-g="H1">Soil tests</h1><p data-g="¶">pH 6.4 by the gate, 6.9 under the walnut. Potassium low in the north bed.</p>' })}${pane({ split: true, note: '<h1 data-g="H1">Notes from Ruth</h1>' + NOTE.short })}</div>`,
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
    [1, 'note', 'Soil tests'],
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
    [1, 'note', 'Soil tests', '', 'pH 6.4 by the gate, 6.9 under the…'],
    [1, 'dir', 'suppliers'],
    [1, 'dir', 'varieties'],
    [0, 'dir', 'journal'],
    [0, 'dir', 'meetings'],
    [0, 'dir', 'people'],
    [0, 'dir', 'recipes'],
    [0, 'dir', 'templates'],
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
.rail.wide { width: 340px; }`,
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
    [3, 'The hedge line'],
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
.tick.is-current { background: var(--ezco-mde-row-current-bar); opacity: 1; }
.pop { position: absolute; left: 8px; top: 12px; width: 240px; padding: 4px; background: var(--ezco-mde-context-menu-bg); border: 1px solid var(--ezco-mde-context-menu-border); border-radius: 8px; box-shadow: var(--ezco-mde-chrome-shadow); z-index: 3; }
.rail.thin { left: 256px; width: 44px; padding: 0; overflow: visible; }
.pane { overflow: visible; }`,
    usualHead() +
        `<div class="body">${pane({
            rail: `<div class="ruler">${ticks}</div><div class="pop">${outlineA}</div>`,
            railClass: 'thin',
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
                BACK.map(([n, d, s], i) => `<div class="bl"><div class="top"><span>${esc(n)}</span><span class="meta">${esc(d)}</span></div><div class="passage">${s}</div></div>`).join('') +
                `<div class="unwritten">${['Pruning tools', 'Ladder safety'].map((n, i) => `<div class="row"><span class="ring"></span><span class="name">${n}</span><span class="spacer"></span><span class="meta">not written</span></div>`).join('')}</div>`,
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
.ring { display: inline-block; width: 11px; height: 11px; border-radius: 50%; border: 1.5px dashed var(--ezco-mde-ink-muted); margin-right: 6px; vertical-align: -1px; }
.nw { margin-top: 10px; }
.nw a { color: var(--ezco-mde-accent-ink); text-decoration: underline dotted; text-underline-offset: 3px; }`,
    usualHead() +
        `<div class="body">${pane({
            rail: '',
            note:
                NOTE.end +
                `<div class="foot"><div class="sum">${chev(true)}<span><b>Linked from 5 notes</b></span><span>·</span><span>2 links lead nowhere yet</span></div>
<div class="cols">${BACK.map(([n, d, s], i) => `<div class="row"><span class="name">${esc(n)} <span class="meta">${esc(d)}</span></span><span class="passage">${s}</span></div>`).join('')}</div>
<div class="nw">${['Pruning tools', 'Ladder safety'].map((n) => `<span class="ring"></span><a>${n}</a> <span class="meta">not written</span>`).join('<span style="display:inline-block;width:18px"></span>')}</div></div>`,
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
            note: NOTE.bramleyBare,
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
.th.is-current { background: var(--ezco-mde-comment-highlight-faint); box-shadow: inset 2px 0 0 var(--ezco-mde-comment-color); }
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
            note: NOTE.bramleyBare,
            side: `<div class="filter"><span class="on">Open 2</span><span>Resolved 1</span><span>All notes</span></div>
<div class="th is-current"><div class="first">A third feels like a lot for a tree this old. Could we do a quarter this year and the rest next winter?</div><div class="about"><b>Ruth</b> on “Take each leader back…” · 21 h · 1 reply · 👍 2</div></div>
<div class="th"><div class="first">It is triploid, so the pollinators have to flower at the same time. Worth checking the group.</div><div class="about"><b>Marek</b> on “Vigorous and triploid” · 16 h · 👍 1</div></div>`,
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
const BANNER_CSS = `@media (max-width: 760px) { .banner .ro { display: none; } .banner .btn { padding: 4px 6px; white-space: nowrap; } .banner { gap: 6px; } }
.banner { display: flex; align-items: center; gap: 10px; margin: 0 0 12px; padding: 8px 12px; border-radius: 8px; background: var(--ezco-mde-row-current-bg); font: 400 13px/18px var(--ezco-mde-chrome-font); }
.banner b { font-weight: 600; }
.banner .spacer { flex: 1; }
.note .changed { background: color-mix(in srgb, var(--ezco-mde-suggestion-color) 12%, transparent); box-shadow: -3px 0 0 var(--ezco-mde-suggestion-color); }`
const shownNote = `<div class="banner">${glyph(NF.history)}<span><b>Yesterday, 14:35</b><span class="ro"> · read only</span></span><span class="spacer"></span><button class="btn">Undo this change</button><button class="btn primary">Restore this version</button><span class="kbd">Esc</span></div>${NOTE.end.replace('<h2 data-g="H2">Open questions</h2>', '<div class="changed"><h2 data-g="H2" style="margin-top:24px">Open questions</h2>').replace('is less sure.</p>', 'is less sure.</p></div>')}`
mock(
    'history-a',
    'History A: a day of rows, the shown version framed over the note',
    BANNER_CSS +
        `.day { font: 600 12px/16px var(--ezco-mde-chrome-font); color: var(--ezco-mde-ink-muted); padding: 6px 8px 4px; }
.en { padding: 6px 8px; border-radius: var(--ezco-mde-row-radius); }
.en.is-current { background: var(--ezco-mde-row-current-bg); box-shadow: inset 3px 0 0 var(--ezco-mde-row-current-bar); }
.en .line { display: flex; gap: 8px; font: 400 13px/18px var(--ezco-mde-chrome-font); }
.en .line .meta { width: 38px; flex: none; }
.en .passage { font-size: 14px; line-height: 20px; margin: 2px 0 0 46px; color: var(--ezco-mde-ink-muted); }`,
    usualHead() +
        `<div class="body">${pane({
            rail: '',
            note: shownNote,
            side: `${ENTRIES.map(([t, what, words, s], i) => `<div class="en${s === 'shown' ? ' is-current is-focus' : ''}"><div class="line"><span class="meta">${t}</span><span>${esc(what)}</span>${i === 0 ? '<span class="spacer"></span><span class="meta" style="width:auto">yesterday</span>' : ''}</div>${words ? `<div class="passage">${words}</div>` : ''}</div>`).join('')}`,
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
                NOTE.end.replace('<h2 data-g="H2">Open questions</h2>', '<div class="changed"><h2 data-g="H2" style="margin-top:24px">Open questions</h2>').replace('is less sure.</p>', 'is less sure.</p></div>'),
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
    `.icons { position: absolute; left: 24px; top: 8px; width: 40px; display: flex; flex-direction: column; align-items: center; gap: 4px; }
.icons span { width: 30px; height: 30px; display: flex; align-items: center; justify-content: center; border-radius: 6px; font-family: var(--cm-icon-font-family); font-size: 16px; color: var(--ezco-mde-ink-muted); position: relative; }
.icons span.on { color: var(--ezco-mde-fg); background: var(--ezco-mde-bg); box-shadow: 0 0 0 1px var(--ezco-mde-divider); }
.icons span.on::before { content: ''; position: absolute; left: -5px; top: 7px; bottom: 7px; width: 2px; border-radius: 1px; background: var(--ezco-mde-accent); }
.icons .tip { position: absolute; left: 36px; top: 4px; width: auto; height: auto; padding: 3px 8px; border-radius: 5px; background: var(--ezco-mde-context-menu-bg); box-shadow: var(--ezco-mde-chrome-shadow); font: 400 12px/16px var(--ezco-mde-chrome-font); color: var(--ezco-mde-fg); white-space: nowrap; z-index: 4; }
`,
    usualHead() +
        `<div class="body">${pane({ rail: `<div class="icons"><span class="on">${NF.list}</span><span>${NF.sitemap}<span class="tip">Files  Ctrl Shift E</span></span><span>${NF.link}</span></div>` + outlineRows, railClass: 'surface keep', note: NOTE.bramley })}</div>`,
)

// ------------------------------------------------------------------------------
// 7. Settings
// ------------------------------------------------------------------------------

const SETTING_CSS = `.set-pane { position: relative; height: calc(100vh - 44px); margin-left: -12px; border-left: 1px solid var(--ezco-mde-divider); background: var(--ezco-mde-bg); padding: 8px 0 8px 12px; overflow: hidden; font-family: var(--ezco-mde-chrome-font); }
.gap { height: 12px; }
.scope { display: flex; gap: 2px; margin-bottom: 14px; }
.scope span { font: 400 12px/16px var(--ezco-mde-chrome-font); padding: 4px 6px; border-radius: 5px; color: var(--ezco-mde-ink-muted); }
.scope span.on { color: var(--ezco-mde-fg); box-shadow: 0 0 0 1px var(--ezco-mde-divider); }
.grp { font: 600 12px/16px var(--ezco-mde-chrome-font); color: var(--ezco-mde-ink-muted); margin: 16px 0 4px; }
.set { display: flex; align-items: center; gap: 10px; min-height: 36px; padding: 4px 8px; border-radius: var(--ezco-mde-row-radius); }
.set.is-focus { box-shadow: var(--ezco-mde-focus-ring) inset; }
.set .what { flex: 1; min-width: 0; }
.set .what .n { font: 400 13px/18px var(--ezco-mde-chrome-font); }
.set .what .d { font: 400 12px/16px var(--ezco-mde-chrome-font); color: var(--ezco-mde-ink-muted); }
.sw { width: 30px; height: 18px; border-radius: 9px; background: var(--ezco-mde-divider); position: relative; flex: none; }
.sw::after { content: ''; position: absolute; left: 2px; top: 2px; width: 14px; height: 14px; border-radius: 50%; background: var(--ezco-mde-bg); box-shadow: 0 1px 2px rgba(0,0,0,.3); }
.sw.on { background: var(--ezco-mde-accent-strong); }
.sw.on::after { left: 14px; }
.sel { font: 400 12px/16px var(--ezco-mde-chrome-font); padding: 4px 8px; border: 1px solid var(--ezco-mde-divider); border-radius: 5px; color: var(--ezco-mde-fg); white-space: nowrap; }
.foot { position: absolute; left: 12px; right: 0; bottom: 12px; font: 400 12px/16px var(--ezco-mde-chrome-font); color: var(--ezco-mde-ink-muted); border-top: 1px solid var(--ezco-mde-divider); padding-top: 8px; }
.foot a { color: var(--ezco-mde-accent-ink); }
`
const setRow = (n, d, ctl, focus = false) => `<div class="set${focus ? ' is-focus' : ''}"><div class="what"><div class="n">${n}</div>${d ? `<div class="d">${d}</div>` : ''}</div>${ctl}</div>`
const sw = (on) => `<span class="sw${on ? ' on' : ''}"></span>`
const settingsBody = (extra = '') => `<div class="set-pane">${extra}<div class="scope"><span class="on">This device</span><span>All my devices</span><span>The vault</span></div>
${setRow('Notes\' font', 'The face notes are set in', '<span class="sel">Source Serif 4 ▾</span>')}
${setRow('Line length', 'Characters a line, about', '<span class="sel">38 ▾</span>')}
${setRow('Notes\' style sheet', 'Your own CSS for notes', '<span class="sel">None ▾</span>')}
<div class="gap"></div>
${setRow('Em dash as you type', '-- becomes —', sw(true))}
${setRow('Ellipsis as you type', '... becomes …', sw(true))}
${setRow('Curly quotes as you type', '"a" becomes “a”', sw(true))}
<div class="gap"></div>
${setRow('Comments beside the note', 'When a note has comments', sw(true))}
<div class="foot">Kept in .settings/theo/devices/4cddeacb.yaml · <a>Open the file</a></div></div>`
mock('settings-a', 'Settings A: a pane of its own', SETTING_CSS, usualHead() + `<div class="body">${pane({ rail: '', note: NOTE.topBare, side: settingsBody() })}</div>`)
mock(
    'settings-error-a',
    'Settings A: the error line',
    SETTING_CSS,
    usualHead() + `<div class="body">${pane({ rail: '', note: NOTE.topBare, side: settingsBody(`<div class="error-line" style="margin-bottom:12px">The settings file had a line that could not be read (line 2, a bracket left open). It was set aside; the measure is back to its default.<div style="margin-top:6px;display:flex;gap:8px"><button class="btn">Open the old file</button><button class="btn quiet">Dismiss</button></div></div>`) })}</div>`,
)

// ------------------------------------------------------------------------------
// 8. The overview: a new tab shows the vault
// ------------------------------------------------------------------------------

mock(
    'overview-a',
    'The overview A: a new tab shows the vault',
    `.ov { max-width: 760px; margin: 40px auto 0; font-family: var(--ezco-mde-chrome-font); width: 100%; padding: 0 24px; }
.ov .find { display: flex; align-items: center; gap: 10px; height: 40px; padding: 0 12px; border: 1px solid var(--ezco-mde-divider); border-radius: 8px; font: 400 15px/20px var(--ezco-mde-chrome-font); color: var(--ezco-mde-ink-muted); box-shadow: var(--ezco-mde-focus-ring); }
.ov .grp { font: 600 12px/16px var(--ezco-mde-chrome-font); color: var(--ezco-mde-ink-muted); margin: 22px 0 6px; }
.ov .two { height: auto; min-height: 44px; flex-direction: column; align-items: stretch; justify-content: center; gap: 0; white-space: normal; padding-top: 5px; padding-bottom: 5px; }
.ov .two .top { display: flex; gap: 8px; align-items: baseline; }
.ov .two .top b { font-weight: 600; }
.ov .two .passage { font-size: 14px; line-height: 20px; color: var(--ezco-mde-ink-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ov .folders { display: flex; flex-wrap: wrap; gap: 6px; }
.ov .folders span { font: 400 13px/18px var(--ezco-mde-chrome-font); padding: 4px 10px; border-radius: 14px; box-shadow: 0 0 0 1px var(--ezco-mde-divider); }
.ov .folders span i { font-style: normal; color: var(--ezco-mde-ink-muted); margin-left: 4px; }`,
    titleRow([tabs([tab('Pruning plan'), tab('New tab', { shown: true })])]) +
        `<div class="body"><div class="ov"><div class="find">${glyph(NF.search)} Find or make a note <span class="spacer"></span><span class="kbd">Ctrl P</span></div>
<div style="height:18px"></div>
${[['Tuesday 18 November', 'journal / 2026', 'today, 06:10', 'Frost forecast for Thursday.'], ['Pruning plan', 'garden', 'yesterday, 17:10', 'The orchard needs a proper winter prune this year.'], ['Notes from Ruth', 'writing', 'yesterday', 'She read the Pruning plan and wants the ladder section first.'], ['Soil tests', 'garden', '3 days ago', 'pH 6.4 by the gate, 6.9 under the walnut.']]
    .map(([n, d, t, line]) => `<div class="row two"><div class="top"><b>${esc(n)}</b><span class="meta">${esc(d)}</span><span class="spacer"></span><span class="meta">${esc(t)}</span></div><div class="passage">${esc(line)}</div></div>`)
    .join('')}
<div style="height:20px"></div>
<div class="folders">${[['garden', 13], ['journal', 8], ['writing', 9], ['people', 3], ['meetings', 2], ['recipes', 1], ['templates', 2]].map(([n, c]) => `<span>${n}<i>${c}</i></span>`).join('')}</div>
<div style="height:20px"></div>
<div class="row">${glyph(NF.plus)}<span class="name">New note</span><span class="spacer"></span><span class="kbd">Ctrl N</span></div>
<div class="row">${glyph(NF.folder)}<span class="name">Import files or a folder</span></div>
<div class="row">${glyph(NF.gear)}<span class="name">Settings</span></div>
</div></div>`,
)

// ------------------------------------------------------------------------------
// 9. The doodle surface
// ------------------------------------------------------------------------------

const DOODLE_SVG = `<svg viewBox="0 0 754 376" width="100%" height="376" style="display:block"><g fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="150" cy="130" rx="45" ry="36"/><ellipse cx="338" cy="112" rx="52" ry="42"/><ellipse cx="540" cy="150" rx="38" ry="30"/><path d="M38 320 L226 282 L414 300 L602 262 L716 270"/></g></svg>`
mock(
    'doodle-a',
    'Doodle A: the sheet first, the tools in one quiet row',
    `.dd { margin-top: 18px; border: 1px solid var(--ezco-mde-divider); border-radius: 8px; overflow: hidden; color: var(--ezco-mde-fg); }
.dd .sheet { background-image: radial-gradient(circle, color-mix(in srgb, var(--ezco-mde-fg) 14%, transparent) 1px, transparent 1.2px); background-size: 24px 24px; }
.dd .tools { display: flex; align-items: center; gap: 4px; height: 36px; padding: 0 8px; border-top: 1px solid var(--ezco-mde-divider); font-family: var(--ezco-mde-chrome-font); }
.dd .sw { width: 16px; height: 16px; border-radius: 50%; margin: 0 3px; }
.dd .sw.on { box-shadow: 0 0 0 2px var(--ezco-mde-bg), 0 0 0 4px var(--ezco-mde-accent); }
.dd .wd { width: 24px; height: 24px; display: inline-flex; align-items: center; justify-content: center; border-radius: 5px; }
.dd .wd i { display: block; border-radius: 50%; background: var(--ezco-mde-fg); }
.dd .wd.on { background: var(--ezco-mde-context-menu-item-bg-hover); }
.dd .sep { width: 1px; height: 18px; background: var(--ezco-mde-divider); margin: 0 6px; }
.dd .ic { width: 28px; height: 28px; display: inline-flex; align-items: center; justify-content: center; border-radius: 5px; font-family: var(--cm-icon-font-family); font-size: 14px; color: var(--ezco-mde-ink-muted); }
.dd .file { margin-left: auto; font: 400 12px/16px var(--ezco-mde-chrome-font); color: var(--ezco-mde-ink-muted); }`,
    titleRow([tabs([tab('Pruning plan'), tab('Orchard map', { shown: true })])]) +
        `<div class="body">${pane({
            rail: '',
            note: `<h1 data-g="H1">Orchard map</h1><p data-g="¶">Where each tree stands, drawn from the gate. The <a>Pruning plan</a> follows this order.</p>
<div class="dd"><div class="sheet">${DOODLE_SVG}</div><div class="tools">${['var(--ezco-mde-fg)', '#2490e9', '#d33', '#ff9100', '#1f9d55'].map((c, i) => `<span class="sw${i === 0 ? ' on' : ''}" style="background:${c}"></span>`).join('')}<span class="ic" title="Another colour">${NF.plus}</span><span class="sep"></span>${[3, 5, 8].map((w, i) => `<span class="wd${i === 1 ? ' on' : ''}"><i style="width:${w}px;height:${w}px"></i></span>`).join('')}<span class="ic" title="Brush">${NF.pencil}</span><span class="sep"></span><span class="ic" title="Undo">${NF.undo}</span><span class="file">orchard-map.svg</span></div></div>`,
        })}</div>`,
)

// ------------------------------------------------------------------------------
// 10. The selection and block menus
// ------------------------------------------------------------------------------

const MENU_CSS = `.menu { position: absolute; padding: 4px; background: var(--ezco-mde-context-menu-bg); border: 1px solid var(--ezco-mde-context-menu-border); border-radius: 8px; box-shadow: var(--ezco-mde-chrome-shadow); z-index: 5; font-family: var(--ezco-mde-chrome-font); }
.menu .sep { height: 1px; background: var(--ezco-mde-divider); margin: 4px 6px; }
.menu .row .kbd { margin-left: auto; }
.bar { position: absolute; display: flex; align-items: center; gap: 2px; padding: 4px; background: var(--ezco-mde-context-menu-bg); border: 1px solid var(--ezco-mde-context-menu-border); border-radius: 8px; box-shadow: var(--ezco-mde-chrome-shadow); z-index: 5; }
.bar .b { width: 30px; height: 28px; display: inline-flex; align-items: center; justify-content: center; border-radius: 5px; font-family: var(--cm-icon-font-family); font-size: 14px; color: var(--ezco-mde-fg); }
.bar .b.is-focus { box-shadow: var(--ezco-mde-focus-ring) inset; }
.bar .b.on { background: var(--ezco-mde-context-menu-item-bg-hover); }
.bar .t { font: 400 12px/16px var(--ezco-mde-chrome-font); padding: 0 8px; height: 28px; display: inline-flex; align-items: center; border-radius: 5px; color: var(--ezco-mde-fg); }
.bar .sep { width: 1px; height: 18px; background: var(--ezco-mde-divider); margin: 0 4px; }
.note .pressed::before { color: var(--ezco-mde-fg); background: var(--ezco-mde-context-menu-item-bg-hover); border-radius: 4px; }
.note .sel { background: color-mix(in srgb, var(--ezco-mde-accent) 28%, transparent); }
.pane { overflow: visible; }`
const LIST_NOTE = NOTE.end
    .replace('<li>The long-handled loppers<ul>', '<li>The <span class="sel">long-handled loppers</span><ul>')
    .replace('<li>New blades ordered from <a>Hedgerow nursery</a>', '<li><span class="sel">New blades ordered from </span><a class="sel">Hedgerow nursery</a>')
    .replace('<li>Expected before the 30th</li><li>Fit them the weekend after</li>', '<li><span class="sel">Expected before the 30th</span></li><li><span class="sel">Fit them the weekend after</span></li>')
mock(
    'selection-a',
    'Selection menu A: a bar above the selection',
    MENU_CSS,
    usualHead() +
        `<div class="body">${pane({ rail: '', note: LIST_NOTE })}<div class="bar" style="left:404px;top:118px"><span class="b is-focus" title="Bold Ctrl B">${NF.bold}</span><span class="b" title="Italic Ctrl I">${NF.italic}</span><span class="b" title="Strikethrough">${NF.strike}</span><span class="b" title="Code">${NF.code}</span><span class="b" title="Link Ctrl K">${NF.link}</span><span class="sep"></span><span class="t">Nested list ▾</span><span class="sep"></span><span class="b" title="Comment Ctrl Alt M">${NF.comment}</span><span class="b" title="More (Shift F10)">⋯</span></div>
<div class="menu" style="left:880px;top:118px;width:230px">${['bullets', 'numbers', 'letters', 'tasks'].map((k, i) => `<div class="row${i === 0 ? ' is-active' : ''}">${glyph([NF.listul, NF.listol, NF.listol, NF.check][i])}<span class="name">Nested list to ${k}</span></div>`).join('')}<div class="sep"></div><div class="row">${glyph(NF.indent)}<span class="name">Indent</span><span class="kbd">Tab</span></div><div class="row">${glyph(NF.outdent)}<span class="name">Outdent</span><span class="kbd">Shift Tab</span></div></div></div>`,
)
mock(
    'blockmenu-a',
    'Block menu A: the system list, beside the block',
    MENU_CSS,
    usualHead() +
        `<div class="body">${pane({ rail: '', note: NOTE.bramley.replace('<p data-g="¶">The Bramley', '<p data-g="¶" class="pressed">The Bramley') })}<div class="menu" style="left:40px;top:96px;width:250px">
<div class="row">${glyph(NF.heading)}<span class="name">Turn into heading</span><span class="kbd">›</span></div>
<div class="row">${glyph(NF.listul)}<span class="name">Turn into list</span><span class="kbd">›</span></div>
<div class="row">${glyph(NF.quote)}<span class="name">Turn into quote or callout</span><span class="kbd">›</span></div>
<div class="sep"></div>
<div class="row">${glyph(NF.comment)}<span class="name">Comment</span><span class="kbd">Ctrl Alt M</span></div>
<div class="row">${glyph(NF.fold)}<span class="name">Fold</span></div>
<div class="row">${glyph(NF.copy)}<span class="name">Copy link to block</span></div>
<div class="sep"></div>
<div class="row danger">${glyph(NF.trash, 'danger')}<span class="name">Delete block</span><span class="kbd">Ctrl Shift K</span></div></div></div>`,
)

// ------------------------------------------------------------------------------
// 11. Dialogs: the palette, a confirmation, sharing
// ------------------------------------------------------------------------------

const PAL_CSS = `.pal { position: absolute; left: 80px; top: 34px; width: 540px; padding: 4px; background: var(--ezco-mde-context-menu-bg); border: 1px solid var(--ezco-mde-context-menu-border); border-radius: 0 8px 8px 8px; box-shadow: var(--ezco-mde-chrome-shadow); z-index: 5; font-family: var(--ezco-mde-chrome-font); }
.pal .two { height: auto; min-height: 44px; flex-direction: column; align-items: stretch; justify-content: center; gap: 0; white-space: normal; padding-top: 5px; padding-bottom: 5px; }
.pal .two .top { display: flex; gap: 8px; align-items: baseline; }
.pal .two .passage { font-size: 14px; line-height: 20px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: var(--ezco-mde-ink-muted); }
.pal .two.is-active .passage { color: rgba(255,255,255,.85); }
.pal .two .passage b { color: var(--ezco-mde-fg); }
.pal .two.is-active .passage b { color: #fff; }
.pal .sep { height: 1px; background: var(--ezco-mde-divider); margin: 4px 6px; }
.pal .cap { font: 400 12px/16px var(--ezco-mde-chrome-font); color: var(--ezco-mde-ink-muted); padding: 6px 8px 2px; }
.pal .row .kbd { margin-left: auto; }
.pane { overflow: visible; }
@media (max-width: 760px) { .pal { width: calc(100vw - 100px); } }`
mock(
    'palette-a',
    'The palette A: names and what they say',
    PAL_CSS,
    titleRow([tabs([`<div class="tab is-shown" style="min-width:200px">${glyph(NF.search)}<span class="name">prun</span></div>`, tab('Inbox')])]) +
        `<div class="pal">
<div class="row two is-active"><div class="top"><b>Pruning plan</b><span class="meta">garden</span><span class="spacer"></span><span class="meta">open</span></div><div class="passage"><b>Prun</b>ing plan, winter 2026</div></div>
<div class="row two"><div class="top"><b>Pruning tools</b><span class="meta">not written</span><span class="spacer"></span><span class="meta">Enter makes it</span></div><div class="passage">Linked from <b>Prun</b>ing plan</div></div>
<div class="row two"><div class="top"><b>Inbox</b><span class="spacer"></span></div><div class="passage">Finish the <b>Prun</b>ing plan before the frost</div></div>
<div class="row muted"><span class="name">6 more notes mention “prun”</span><span class="kbd">↓</span></div>
<div class="sep"></div>
<div class="row">${glyph(NF.plus)}<span class="name">New note “prun”</span><span class="kbd">Ctrl Enter</span></div>
<div class="row">${glyph(NF.pencil)}<span class="name">Rename this note to “prun”</span></div>
</div><div class="body">${pane({ rail: '', note: NOTE.top })}</div>`,
)
mock(
    'confirm-a',
    'A confirmation A: the act named in red, No first',
    PAL_CSS + `.ask { padding: 8px 8px 6px; font: 400 13px/18px var(--ezco-mde-chrome-font); } .ask b { font-weight: 600; }`,
    titleRow([tabs([`<div class="tab is-shown" style="min-width:200px">${glyph(NF.trash)}<span class="name">Delete?</span></div>`, tab('Inbox')])]) +
        `<div class="pal" style="width:400px"><div class="ask">Delete <b>Soil tests</b> (garden)? Two notes link to it; the links will lead nowhere.</div>
<div class="row is-focus"><span class="name">Keep it</span><span class="kbd">Esc</span></div>
<div class="row danger">${glyph(NF.trash, 'danger')}<span class="name">Delete “Soil tests”</span><span class="kbd">Ctrl Enter</span></div></div>
<div class="body">${pane({ rail: '', note: NOTE.top })}</div>`,
)
mock(
    'share-a',
    "Sharing A: choices as the system's rows",
    `.dlg { position: absolute; left: 50%; top: 60px; transform: translateX(-50%); width: 360px; padding: 6px; background: var(--ezco-mde-context-menu-bg); border: 1px solid var(--ezco-mde-context-menu-border); border-radius: 10px; box-shadow: var(--ezco-mde-chrome-shadow); font-family: var(--ezco-mde-chrome-font); z-index: 5; }
.dlg .t { font: 600 13px/18px var(--ezco-mde-chrome-font); padding: 8px 8px 2px; }
.dlg .cap { font: 400 12px/16px var(--ezco-mde-chrome-font); color: var(--ezco-mde-ink-muted); padding: 8px 8px 2px; }
.dlg .radio { width: 14px; height: 14px; border-radius: 50%; border: 1.5px solid var(--ezco-mde-ink-muted); flex: none; box-sizing: border-box; }
.dlg .radio.on { border: 4.5px solid var(--ezco-mde-accent-strong); }
.dlg .row { height: auto; min-height: 28px; align-items: flex-start; padding-top: 5px; padding-bottom: 5px; white-space: normal; }
.dlg .row .radio { margin-top: 2px; }
.dlg .row .d { display: block; font: 400 12px/16px var(--ezco-mde-chrome-font); color: var(--ezco-mde-ink-muted); }
.dlg .acts { display: flex; gap: 8px; justify-content: flex-end; padding: 10px 8px 6px; border-top: 1px solid var(--ezco-mde-divider); margin-top: 6px; }`,
    usualHead() +
        `<div class="dlg"><div class="t">Share “Pruning plan”</div>
<div class="cap">What</div>
<div class="row is-focus"><span class="radio on"></span><span>This note<span class="d">Only this note and its comments</span></span></div>
<div class="row"><span class="radio"></span><span>With the notes it links to<span class="d">6 notes</span></span></div>
<div class="row"><span class="radio"></span><span>The whole vault<span class="d">40 notes</span></span></div>
<div class="cap">Who may</div>
<div class="row"><span class="radio on"></span><span>Read</span></div>
<div class="row"><span class="radio"></span><span>Comment and suggest</span></div>
<div class="row"><span class="radio"></span><span>Edit</span></div>
<div class="acts"><button class="btn quiet">Cancel</button><button class="btn primary">Make the link</button></div></div>
<div class="body">${pane({ rail: '', note: NOTE.top })}</div>`,
)

// ------------------------------------------------------------------------------
// The system's states, side by side (the one place hover is drawn), and the
// rail as pick 3 builds it: outline A over tree A, no switcher
// ------------------------------------------------------------------------------

mock(
    'states',
    'The states of a row, at rest and not',
    `.states { position: absolute; left: 40px; top: 60px; display: grid; grid-template-columns: repeat(2, 300px); gap: 24px 40px; }
.states .surf { background: var(--ezco-mde-rail-bg); padding: 8px 4px; border-radius: 6px; }
.states .lab { font: 400 12px/16px var(--ezco-mde-chrome-font); color: var(--ezco-mde-ink-muted); margin: 0 0 6px 2px; }`,
    titleRow([tabs([tab('Pruning plan', { shown: true })])]) +
        `<div class="states"><div><div class="lab">On the rail: rest, hover, current, focus, current with focus</div><div class="surf"><div class="row">Before the first frost</div><div class="row is-hover">The old Bramley (hover)</div><div class="row is-current">Leaders (current)</div><div class="row is-focus">Tip-bearers (focus)</div><div class="row is-current is-focus">The hedge line (current, focus)</div></div></div>
<div><div class="lab">In a menu: rest, hover, chosen, danger</div><div class="surf" style="background:var(--ezco-mde-context-menu-bg);box-shadow:var(--ezco-mde-chrome-shadow)"><div class="row">Comment</div><div class="row is-hover">Fold (hover)</div><div class="row is-active">Copy link to block (chosen)</div><div class="row danger">${glyph(NF.trash, 'danger')}Delete block</div></div></div></div>`,
)

mock(
    'rail-stack',
    'Pick 3 as built without the switcher: outline A over tree A',
    `.rail .split { margin: 10px 4px 8px; border-top: 1px solid var(--ezco-mde-divider); }
.dot { color: var(--ezco-mde-ink-muted); margin-right: -4px; }`,
    usualHead() + `<div class="body">${pane({ rail: outlineA + '<div class="split"></div>' + treeA, railClass: 'surface', note: NOTE.bramley })}</div>`,
)

for (const [name, html] of Object.entries(MOCKS)) fs.writeFileSync(path.join(here, `${name}.html`), html)
console.log('wrote', Object.keys(MOCKS).length, 'mock-ups:', Object.keys(MOCKS).join(' '))
