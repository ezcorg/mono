// SPDX-License-Identifier: AGPL-3.0-only
// The pieces every mock-up is made of: the page around it (the app's tokens,
// the frame, the proposed system), the window's title row, the note's text,
// and small helpers for rows and icons. make.mjs composes them into one
// static HTML file per alternative.

export const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** A whole mock-up page: the sheets, then the proposal's own CSS, then the
 *  window. */
export const page = ({ title, css = '', body }) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title>
<link rel="stylesheet" href="tokens.css"><link rel="stylesheet" href="frame.css"><link rel="stylesheet" href="system.css">
<style>${css}</style></head>
<body><div class="win">${body}</div></body></html>
`

// ---- Icons: the Nerd Font set the app ships (UbuntuMono NF), by code
// point, and the chevron the tree already draws as SVG.
export const NF = {
    file: '', // nf-fa-file_text
    fileO: '', // nf-fa-file_text_o
    folder: '', // nf-fa-folder
    image: '', // nf-fa-file_image_o
    list: '', // nf-fa-list
    tree: '', // nf-fa-tree
    link: '', // nf-fa-link
    search: '',
    clock: '', // nf-fa-clock_o
    comment: '', // nf-fa-comment_o
    gear: '',
    plus: '',
    close: '',
    history: '', // nf-fa-history
    trash: '',
    bold: '',
    italic: '',
    strike: '',
    code: '',
    eraser: '',
    indent: '',
    outdent: '',
    listul: '',
    listol: '',
    check: '', // nf-fa-check_square_o
    quote: '',
    heading: '',
    fold: '',
    sitemap: '',
    columns: '',
    share: '',
    copy: '',
    users: '',
    eye: '',
    pencil: '',
    warning: '',
    smile: '',
    undo: '',
}
export const glyph = (code, extra = '') => `<span class="glyph${extra ? ' ' + extra : ''}" aria-hidden="true">${code}</span>`
export const chev = (open = false) => `<span class="chev"><svg viewBox="0 0 16 16" aria-hidden="true"${open ? ' style="transform: rotate(90deg)"' : ''}><path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></span>`

// ---- The title row. `heads` is one HTML string per pane.
export const titleRow = (heads, focused = 0) => `<div class="head"><div class="panes-head">${heads.map((h, i) => `<div class="pane-head${i === focused ? ' is-focused' : ''}">${h}</div>`).join('')}</div><div class="toggle"><span>☀</span><span>◐</span><b>☾</b></div></div>`

/** The pane bar as proposed (pane bar A): names, not paths; Inter; the
 *  shown tab joined to the note; × on the shown tab and on hover only; the
 *  focused pane's shown tab marked by a 2px accent line. Used by every
 *  mock-up, so the set reads as one design. */
export const TABS_CSS = `
.tabs { display: flex; align-items: flex-end; min-width: 0; height: 100%; }
/* C6's stages kept: tabs at their width, then shrinking to a floor (four
   characters and the ellipsis; the shown tab's higher), then the strip
   scrolls with a faded end; "+" stands outside the scrolling part. */
.strip { display: flex; align-items: flex-end; gap: 2px; min-width: 0; height: 100%; overflow: hidden; }
.strip > .tab { flex: 0 1 auto; min-width: 62px; }
.strip > .tab.is-shown { flex: 0 0.2 auto; min-width: 104px; }
@media (max-width: 760px) { .strip { mask-image: linear-gradient(to right, #000 calc(100% - 24px), transparent); } }
.tab { height: 28px; display: flex; align-items: center; gap: 6px; padding: 0 10px; border-radius: 6px 6px 0 0; font: 400 13px/18px var(--ezco-mde-chrome-font); color: var(--ezco-mde-ink-muted); white-space: nowrap; min-width: 0; max-width: 200px; border: 1px solid transparent; border-bottom: 0; position: relative; }
.tab .name { overflow: hidden; text-overflow: ellipsis; }
.tab .x { font-family: var(--cm-icon-font-family); font-size: 11px; color: var(--ezco-mde-ink-muted); width: 14px; text-align: center; visibility: hidden; }
.tab.is-hover { background: var(--ezco-mde-context-menu-item-bg-hover); color: var(--ezco-mde-fg); }
.tab.is-hover .x, .tab.is-shown .x { visibility: visible; }
.tab.is-shown { color: var(--ezco-mde-fg); background: var(--ezco-mde-bg); border-color: var(--ezco-mde-divider); margin-bottom: -1px; height: 29px; }
.pane-head.is-focused .tab.is-shown::before { content: ''; position: absolute; left: -1px; right: -1px; top: -1px; height: 2px; border-radius: 2px 2px 0 0; background: var(--ezco-mde-accent); }
.tab .dir { color: var(--ezco-mde-ink-muted); }
/* A's narrow fallback (a pane narrower than its tabs' floors): the other
   tabs fold into a count that opens them as a list (pane bar B's list). */
.more { display: none; height: 24px; margin: 0 0 3px 4px; padding: 0 8px; align-items: center; border-radius: 5px; font: 400 12px/16px var(--ezco-mde-chrome-font); color: var(--ezco-mde-ink-muted); white-space: nowrap; box-shadow: 0 0 0 1px var(--ezco-mde-divider); }
.fold-narrow .more { }
.tab-add { height: 28px; width: 28px; display: inline-flex; align-items: center; justify-content: center; font-family: var(--cm-icon-font-family); font-size: 12px; color: var(--ezco-mde-ink-muted); flex: none; }
`
export const tab = (name, { shown = false, hover = false, dir = null } = {}) =>
    `<div class="tab${shown ? ' is-shown' : ''}${hover ? ' is-hover' : ''}">${dir ? `<span class="dir">${esc(dir)} /</span>` : ''}<span class="name">${esc(name)}</span><span class="x">${NF.close}</span></div>`
export const tabs = (items) => {
    const others = items.filter((t) => !t.includes('is-shown')).length
    return `<div class="tabs"><div class="strip">${items.join('')}</div><span class="more">${others} more ▾</span><span class="tab-add">${NF.plus}</span></div>`
}

// ---- The note's text, in parts: a mock-up shows the part its pane needs.
const CARD = `<aside class="card-at"><div class="card is-open"><div class="by">Ruth <span class="meta">21 h</span><span class="fold">⌄</span></div><div class="say">A third feels like a lot for a tree this old. Could we do a quarter this year?</div><div class="chips"><span class="chip">1 reply</span><span class="chip">👍 2</span></div></div></aside>`
const CHIP = `<span class="cchip"><span class="glyph"></span>2</span>`
// The card beside its words: a sibling of the paragraph in one positioned
// wrapper (an aside cannot sit inside a <p>).
const mark = (card) => `<div class="cwrap"><p data-g="¶"><mark>Take each leader back by a third</mark>${CHIP}, to an outward-facing bud.</p>${card ? CARD : ''}</div>`
const top = (card) => `<h1 data-g="H1">Pruning plan, winter 2026</h1>
<p data-g="¶">The orchard needs a proper winter prune this year. The notes below follow the <a>Soil tests</a> from October and the frost window in <a>Frost dates</a>. Varieties are described in <a>Apples</a> and <a>Pears</a>; tools still to buy are in <a class="new">Pruning tools</a>, and Ruth wants a page on <a class="new">Ladder safety</a>.</p>
<h2 data-g="H2">Before the first frost</h2>
<p data-g="¶">Most of the work waits until the leaves are down, but two jobs cannot.</p>
<h3 data-g="H3">The old Bramley</h3>
<p data-g="¶">The Bramley by the gate carries most of the crop and most of the trouble. Last year's water shoots shaded the centre and the fruit there stayed small.</p>
<h4 data-g="H4">Leaders</h4>
${mark(card)}
<h5 data-g="H5">Tip-bearers</h5>
<p data-g="¶">Leave the tip-bearing laterals alone: cutting them removes next year's fruit.</p>`
const bramley = (card) => `<h3 data-g="H3" style="margin-top:8px">The old Bramley</h3>
<p data-g="¶">The Bramley by the gate carries most of the crop and most of the trouble. Last year's water shoots shaded the centre and the fruit there stayed small.</p>
<h4 data-g="H4">Leaders</h4>
${mark(card)}
<h5 data-g="H5">Tip-bearers</h5>
<p data-g="¶">Leave the tip-bearing laterals alone: cutting them removes next year's fruit.</p>
<h6 data-g="H6">Spur thinning on the north side</h6>
<p data-g="¶">Thin the oldest spur systems to two or three buds, starting from the trunk.</p>
<h3 data-g="H3">The hedge line</h3>
<p data-g="¶">Cut the hawthorn back before the birds start nesting in March.</p>
<h2 data-g="H2">The young trees</h2>
<p data-g="¶">Formative pruning only: an open centre, three or four main branches.</p>`

/** The note's text in parts, with the furniture the app draws (gutter
 *  marks, the comment's chip; its card beside it unless the end side holds
 *  another pane: `…Bare`). */
export const NOTE = {
    top: top(true),
    topBare: top(false),
    bramley: bramley(true),
    bramleyBare: bramley(false),
    end: `<h2 data-g="H2" style="margin-top:8px">Tools and timing</h2>
<ul data-g="–"><li>Secateurs, cleaned and sharpened</li><li>The long-handled loppers<ul><li>New blades ordered from <a>Hedgerow nursery</a><ul><li>Expected before the 30th</li><li>Fit them the weekend after</li></ul></li><li>The old pair goes to the allotment shed</li></ul></li><li>A pruning saw for anything over 2 cm</li></ul>
<h2 data-g="H2">Open questions</h2>
<p data-g="¶">Is it worth grafting a second variety onto the Bramley? Marek thinks so; the research in <a>Grafting methods</a> is less sure.</p>`,
    short: `<p data-g="¶" style="margin-top:4px">She read the <a>Pruning plan</a> and wants the ladder section first.</p>`,
}

/** One pane of the body: the rail (or none), the gutter, the note, the end
 *  side (or the balancing room). */
export const pane = ({ rail = null, railClass = '', note, side = null, split = false }) =>
    `<div class="pane${side !== null ? ' has-side' : ''}${split ? ' split' : ''}">${rail !== null ? `<div class="rail ${railClass}">${rail}</div>` : ''}<div class="gutter"></div><div class="note">${note}</div>${side !== null ? `<div class="side">${side}</div>` : ''}</div>`

/** The usual title row: one pane, the main note shown, two other tabs. */
export const usualHead = () => titleRow([tabs([tab('Pruning plan', { shown: true }), tab('Inbox'), tab('Soil tests')])])
