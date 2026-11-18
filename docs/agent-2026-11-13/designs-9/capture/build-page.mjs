// SPDX-License-Identifier: AGPL-3.0-only
// ==============================================================================
// The page: index.html from the critique's text (content.mjs), the
// measurements (shots/measurements.json, capture.mjs) and the mock-ups'
// renders (shots/, render.mjs)
// ==============================================================================
//
//   node build-page.mjs                 designs-9/index.html, images in shots/
//   node build-page.mjs --to <dir>      <dir>/index.html with every PNG beside
//                                       it (the hand-off: flat, file:// safe)
//
// The page is static: inline CSS, no script, no network.
import fs from 'node:fs'
import path from 'node:path'
import { designs } from './lib.mjs'
import { contrast, parseColor } from './measure.mjs'
import * as content from './content.mjs'

const args = process.argv.slice(2)
const toAt = args.indexOf('--to')
const target = toAt >= 0 ? path.resolve(args[toAt + 1]) : designs
const flat = toAt >= 0
const shots = path.join(designs, 'shots')
const m = JSON.parse(fs.readFileSync(path.join(shots, 'measurements.json'), 'utf8'))

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const img = (file) => (flat ? file : `shots/${file}`)
const exists = (file) => fs.existsSync(path.join(shots, file))

/** A figure: the PNG, linked to itself at full size, and its caption. */
function figure(file, caption) {
    if (!exists(file)) return `<figure class="missing"><div>not shot: ${esc(file)}</div><figcaption>${caption}</figcaption></figure>`
    return `<figure><a href="${img(file)}" target="_blank" rel="noopener"><img src="${img(file)}" alt="${esc(caption.replace(/<[^>]+>/g, ''))}" loading="lazy"></a><figcaption>${caption}</figcaption></figure>`
}

/** A figure showing `shown` and linking to `whole`. */
function figureOf(shown, whole, caption) {
    return `<figure><a href="${img(whole)}" target="_blank" rel="noopener"><img src="${img(shown)}" alt="${esc(caption.replace(/<[^>]+>/g, ''))}" loading="lazy"></a><figcaption>${caption} <a href="${img(whole)}" target="_blank" rel="noopener">(whole window)</a></figcaption></figure>`
}

/** A shot as its pane's crop when there is one (crop.mjs), linked to the
 *  whole window. */
const pic = (file, caption) => (exists(`crop-${file}`) ? figureOf(`crop-${file}`, file, caption) : figure(file, caption))

/** The four conditions of a scene: the wide two as the pane's crop, two
 *  across (readable at the page's width), then the narrow two. */
function fourShots(scene) {
    const wide = ['light-wide', 'dark-wide'].filter((k) => exists(`${scene}-${k}.png`)).map((k) => pic(`${scene}-${k}.png`, k === 'light-wide' ? 'light, 1440' : 'dark, 1440'))
    const narrow = ['light-narrow', 'dark-narrow'].filter((k) => exists(`${scene}-${k}.png`)).map((k) => figure(`${scene}-${k}.png`, k === 'light-narrow' ? 'light, 700' : 'dark, 700'))
    return `<div class="grid g2">${wide.join('')}</div>${narrow.length ? `<div class="grid g3n">${narrow.join('')}</div>` : ''}`
}

// ------------------------------------------------------------------------------
// The consistency table, from the measurements
// ------------------------------------------------------------------------------

/** A computed colour as a short rgba(), for the table. */
const short = (text) => {
    const c = parseColor(text)
    if (!c) return text
    const r = (v) => Math.round(v)
    return c.a === 1 ? `rgb(${r(c.r)},${r(c.g)},${r(c.b)})` : `rgba(${r(c.r)},${r(c.g)},${r(c.b)},${+c.a.toFixed(2)})`
}
const px = (v) => (v == null ? '–' : `${Math.round(v * 10) / 10}`)
const uniq = (xs) => [...new Set(xs)]

function paneRow(name, scene, notes) {
    const light = m[scene]?.['light-wide']
    const dark = m[scene]?.['dark-wide']
    const p = light?.pane
    if (!p) return `<tr><th>${name}</th><td colspan="10">not drawn at 1440 in the shot</td></tr>`
    const rows = p.rows
    const heights = uniq(rows.map((r) => r.height)).sort((a, b) => a - b)
    const sizes = uniq(rows.map((r) => `${r.fontSize} ${r.fontFamily}${r.fontWeight !== '400' ? ' ' + r.fontWeight : ''}`))
    const lefts = rows.map((r) => r.textLeft).filter((v) => v != null)
    const inset = lefts.length ? Math.min(...lefts) : null
    const hover = light.hover ? (light.hover.before.bg === light.hover.after.bg ? 'none' : `fill ${short(light.hover.after.bg)}`) : '–'
    const sel = p.selected ? `${short(p.selected.background)} / ${short(p.selected.color)}` : '–'
    const f = light.focus
    const focus = !f ? '–' : !f.focusable ? 'not focusable' : f.boxShadow !== 'none' ? `ring (box-shadow)` : !/^none/.test(f.outline) ? `outline ${f.outline.split(' ').slice(0, 2).join(' ')}` : f.background !== 'rgba(0, 0, 0, 0)' ? 'fill only' : 'nothing visible'
    // The rows' text against the pane, both themes (WCAG AA: 4.5 under 18px).
    const ratio = (cond) => {
        const c = cond?.pane
        if (!c?.rows.length) return '–'
        // Each row against what it is drawn on: its own fill if it has one
        // (the selected row's accent), else the pane's.
        const scored = c.rows.map((x) => ({ x, ratio: contrast(x.color, (parseColor(x.background)?.a ?? 0) > 0 ? x.background : c.background, c.background) }))
        const worst = scored.reduce((a, b) => (b.ratio < a.ratio ? b : a))
        return `<span class="${worst.ratio < 4.5 ? 'bad' : 'ok'}" title="${esc(worst.x.text)}">${worst.ratio.toFixed(2)}</span> <small>(${esc(worst.x.text.slice(0, 18))})</small>`
    }
    return `<tr><th>${name}</th><td>${heights.map(px).join(', ')}</td><td>${sizes.map(esc).join('<br>')}</td><td>${px(inset)}</td><td>${notes.header}</td><td>${notes.icons}</td><td>${esc(hover)}</td><td>${esc(sel)}</td><td>${esc(focus)}</td><td>${ratio(light)} / ${ratio(dark)}</td><td>${notes.empty}</td><td>${notes.error}</td></tr>`
}

function consistencyTable() {
    const body = content.consistency.map(([name, scene, notes]) => paneRow(name, scene, notes)).join('\n')
    return `<div class="scroll"><table class="measure">
<thead><tr><th>pane</th><th>row height px</th><th>type (size, face, weight)</th><th>text inset px</th><th>header</th><th>icons</th><th>hover</th><th>selected bg / ink</th><th>focus</th><th>worst row contrast light / dark</th><th>empty state</th><th>error state</th></tr></thead>
<tbody>${body}</tbody></table></div>`
}

/** One pane's rows, measured: where each row's text starts and its box. */
function rowsTable(scene, cond = 'light-wide') {
    const p = m[scene]?.[cond]?.pane
    if (!p?.rows.length) return ''
    const rows = p.rows
        .map((r) => `<tr><td>${esc(r.text)}</td><td>${px(r.top)}</td><td>${px(r.height)}</td><td>${px(r.textLeft)}</td><td>${esc(r.fontSize)} ${esc(r.fontFamily)} ${esc(r.fontWeight)}</td><td>${esc(r.lineHeight)}</td></tr>`)
        .join('')
    return `<details><summary>The rows, measured (${cond}, px from the pane's box: ${p.rect.width}×${p.rect.height} at ${p.rect.left},${p.rect.top})</summary><table class="measure small"><thead><tr><th>text</th><th>top</th><th>height</th><th>text left</th><th>type</th><th>line height</th></tr></thead><tbody>${rows}</tbody></table></details>`
}

function keyboard() {
    const k = m.keyboard
    if (!k) return '<p>Not run.</p>'
    const list = (xs) => `<ol class="keys">${xs.map((x) => `<li>${esc(x)}</li>`).join('')}</ol>`
    return `<div class="cols"><div><h4>Tab ×20 from the note (tree and links open)</h4>${list(k.tab)}</div><div><h4>Shift+Tab ×12 from the note</h4>${list(k.back)}</div><div><h4>The tree: its open file focused, then</h4>${list(k.tree)}<h4>The outline: its first link focused, then</h4>${list(k.outline)}</div></div>`
}

// ------------------------------------------------------------------------------
// The page
// ------------------------------------------------------------------------------

/** A pane's current shot beside its alternatives: light at 1440 large,
 *  two across (now, A, then B), then the other conditions small. */
function compare(scene, alts, { conds = ['light-wide', 'dark-wide', 'light-narrow', 'dark-narrow'] } = {}) {
    const label = { 'light-wide': 'light, 1440', 'dark-wide': 'dark, 1440', 'light-narrow': 'light, 700', 'dark-narrow': 'dark, 700' }
    const cellsOf = (cond) => [pic(`${scene}-${cond}.png`, `<b>now</b> · ${label[cond]}`), ...alts.map(([name, title]) => pic(`mock-${name}-${cond}.png`, `<b>${esc(title)}</b> · ${label[cond]}`))]
    const [first, ...rest] = conds
    const big = `<div class="grid g2">${cellsOf(first).join('')}</div>`
    const small = rest.map((cond) => `<div class="grid g${alts.length + 1} small">${cellsOf(cond).join('')}</div>`).join('')
    return big + (small ? `<details open><summary>The other conditions</summary>${small}</details>` : '')
}

/** The new tokens, each with its values and the ratios it is used at. */
function tokenTable(rows) {
    const body = rows
        .map(([name, light, dark, why, pairs]) => {
            const ratios = pairs
                .map(([what, fl, bl, fd, bd, min]) => {
                    const l = contrast(fl, bl, bl)
                    const d = contrast(fd, bd, bd)
                    const cls = (v) => (v < min ? 'bad' : 'ok')
                    return `${esc(what)}: <span class="${cls(l)}">${l.toFixed(2)}</span> / <span class="${cls(d)}">${d.toFixed(2)}</span> (needs ${min})`
                })
                .join('<br>')
            return `<tr><th><code>${esc(name)}</code></th><td><span class="chip" style="background:${light}"></span> <code>${esc(light)}</code></td><td><span class="chip" style="background:${dark}"></span> <code>${esc(dark)}</code></td><td>${why}</td><td>${ratios}</td></tr>`
        })
        .join('')
    return `<div class="scroll"><table class="measure"><thead><tr><th>new token</th><th>light</th><th>dark</th><th>why it is needed</th><th>contrast light / dark</th></tr></thead><tbody>${body}</tbody></table></div>`
}

// ------------------------------------------------------------------------------
// The second round: the system in the real app (sys-… shots, sys-measurements)
// ------------------------------------------------------------------------------

const sysFile = path.join(shots, 'sys-measurements.json')
const ms = fs.existsSync(sysFile) ? JSON.parse(fs.readFileSync(sysFile, 'utf8')) : {}

/** Today's real pane beside the same pane with the override. */
function sysCompare(scene) {
    const row = (cond, label) => `<div class="grid g2">${pic(`${scene}-${cond}.png`, `<b>today</b> · ${label}`)}${pic(`sys-${scene}-${cond}.png`, `<b>with the override</b> · ${label}`)}</div>`
    const narrow = ['light-narrow', 'dark-narrow'].flatMap((c) => [figure(`${scene}-${c}.png`, `today · ${c.replace('-narrow', '')}, 700`), figure(`sys-${scene}-${c}.png`, `override · ${c.replace('-narrow', '')}, 700`)])
    return row('light-wide', 'light, 1440') + row('dark-wide', 'dark, 1440') + (exists(`sys-${scene}-light-narrow.png`) ? `<details><summary>At 700</summary><div class="grid g4 small">${narrow.join('')}</div></details>` : '')
}

/** Row heights, contrast and focus, today against the override, from the DOM. */
function sysTable(scenes) {
    const worst = (c) => {
        if (!c?.pane?.rows.length) return null
        return Math.min(...c.pane.rows.map((x) => contrast(x.color, (parseColor(x.background)?.a ?? 0) > 0 ? x.background : c.pane.background, c.pane.background)))
    }
    const cell = (v) => (v == null ? '–' : `<span class="${v < 4.5 ? 'bad' : 'ok'}">${v.toFixed(2)}</span>`)
    const heights = (c) => (c?.pane?.rows.length ? uniq(c.pane.rows.map((r) => Math.round(r.height * 10) / 10)).sort((a, b) => a - b).join(', ') : '–')
    const type = (c) => (c?.pane?.rows.length ? uniq(c.pane.rows.map((r) => `${r.fontSize} ${r.fontFamily}`)).join('; ') : '–')
    const ring = (c) => {
        const f = c?.focus
        if (!f) return '–'
        if (!f.focusable) return 'not focusable'
        return /0px 0px 0px 2px/.test(f.boxShadow) || /0px 0px 0px 1\.5px/.test(f.boxShadow) ? 'ring' : !/^none/.test(f.outline) ? 'outline' : 'none drawn'
    }
    const body = scenes
        .map(([name, scene]) => {
            const a = m[scene] ?? {}
            const b = ms[scene] ?? {}
            return `<tr><th>${name}</th><td>${heights(a['light-wide'])}</td><td><b>${heights(b['light-wide'])}</b></td><td>${type(a['light-wide'])}</td><td><b>${type(b['light-wide'])}</b></td><td>${cell(worst(a['light-wide']))} / ${cell(worst(a['dark-wide']))}</td><td>${cell(worst(b['light-wide']))} / ${cell(worst(b['dark-wide']))}</td></tr>`
        })
        .join('')
    return `<div class="scroll"><table class="measure"><thead><tr><th>pane</th><th>row heights today</th><th>with the override</th><th>type today</th><th>with the override</th><th>worst row contrast today (light / dark)</th><th>with the override</th></tr></thead><tbody>${body}</tbody></table></div>`
}

function sysKeys() {
    const k = ms.keyboard
    if (!k) return '<p>Not run.</p>'
    const list = (xs) => `<ol class="keys">${xs.map((x) => `<li class="${/\[no ring\]/.test(x) ? 'bad' : ''}">${esc(x)}</li>`).join('')}</ol>`
    return `<div class="cols"><div><h4>Tab ×20 from the note</h4>${list(k.tab)}</div><div><h4>The tree, then the arrows</h4>${list(k.tree)}</div><div><h4>The outline, then the arrows and Tab</h4>${list(k.outline)}</div></div>`
}

const walksFile = path.join(shots, 'proto-walks.json')
const pw = fs.existsSync(walksFile) ? JSON.parse(fs.readFileSync(walksFile, 'utf8')) : {}

/** A prototype's keyboard walk: each key, what had the focus after it,
 *  whether a ring was drawn, and the frame shot then. */
function walkTable(name, shotPrefix = `${name}-key-`) {
    const steps = pw[name]
    if (!steps) return '<p>Not run.</p>'
    const rows = steps
        .map((st, i) => {
            const f = name === 'panebar-fold' ? `proto-panebar-fold-${i + 1}.png` : `proto-${shotPrefix}${String(i + 1).padStart(2, '0')}.png`
            return `<tr><td>${i + 1}</td><td><span class="kbd">${esc(st.key)}</span></td><td>${esc(st.what)}</td><td class="${st.ring || /div|body/.test(st.what) ? 'ok' : 'bad'}">${st.ring ? 'ring' : /div|body/.test(st.what) ? 'the note (its caret)' : 'none'}</td><td>${exists(f) ? `<a href="${img(f)}" target="_blank" rel="noopener">frame</a>` : ''}</td></tr>`
        })
        .join('')
    return `<table class="measure small"><thead><tr><th></th><th>key</th><th>the focus after it</th><th>drawn</th><th></th></tr></thead><tbody>${rows}</tbody></table>`
}

/** Frames in a row, small, each linked. */
function frames(files, captions) {
    return `<div class="grid g${Math.min(files.length, 4)} small">${files.map((f, i) => figure(f, captions[i])).join('')}</div>`
}

const walks2File = path.join(shots, 'proto2-walks.json')
const pw2 = fs.existsSync(walks2File) ? JSON.parse(fs.readFileSync(walks2File, 'utf8')) : {}
/** A third-round walk's whole log: each step, what had the focus after it,
 *  a ring or not, what the prototype said; its frame linked. */
function walkLog(name, open = false) {
    const steps = pw2[name]
    if (!steps) return '<p>Not run.</p>'
    const lost = steps.filter((x) => x.what === 'body').length
    const rows = steps
        .map((st, i) => {
            const f = `proto-${name}-key-${String(i + 1).padStart(2, '0')}.png`
            return `<tr><td>${i + 1}</td><td><span class="kbd">${esc(st.key)}</span></td><td>${esc(st.what)}</td><td class="${st.ring ? 'ok' : ''}">${st.ring ? 'ring' : ''}</td><td>${esc(st.said)}</td><td>${exists(f) ? `<a href="${img(f)}" target="_blank" rel="noopener">frame</a>` : ''}</td></tr>`
        })
        .join('')
    return `<details${open ? ' open' : ''}><summary>The walk's log: ${steps.length} steps, the focus on the body ${lost} times</summary><table class="measure small"><thead><tr><th></th><th>key or act</th><th>the focus after it</th><th>drawn</th><th>what it said (and a menu's two marks)</th><th></th></tr></thead><tbody>${rows}</tbody></table></details>`
}
const anatomyFile = path.join(shots, 'state-anatomy.json')
const anatomy = fs.existsSync(anatomyFile) ? JSON.parse(fs.readFileSync(anatomyFile, 'utf8')) : null
const helpers = { walkLog, pw2, anatomy, figure, fourShots, rowsTable, consistencyTable, keyboard, compare, tokenTable, sysCompare, sysTable, sysKeys, walkTable, frames, pw, pic, esc, contrast, parseColor, exists, m, ms }
const sections = content.sections(helpers)
const nav = sections.map((s) => `<li><a href="#${s.id}">${esc(s.title)}</a>${s.children ? `<ol>${s.children.map((c) => `<li><a href="#${c.id}">${esc(c.title)}</a></li>`).join('')}</ol>` : ''}</li>`).join('')
const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>eznote's panes: critique and redesign proposals (mission 9)</title>
<style>${fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), 'page.css'), 'utf8')}</style></head>
<body><main>
${content.intro(helpers)}
<nav class="toc"><h2>Contents</h2><ol>${nav}</ol></nav>
${sections.map((s) => `<section id="${s.id}"><h2>${esc(s.title)}</h2>${s.html}${(s.children ?? []).map((c) => `<section id="${c.id}" class="pane"><h3>${esc(c.title)}</h3>${c.html}</section>`).join('\n')}</section>`).join('\n')}
</main></body></html>
`
fs.mkdirSync(target, { recursive: true })
fs.writeFileSync(path.join(target, 'index.html'), html)
if (flat) for (const file of fs.readdirSync(shots)) if (file.endsWith('.png')) fs.copyFileSync(path.join(shots, file), path.join(target, file))
// The prototypes beside the page, with the sheets they load (prototypes/x.html
// loads ../mockups/*.css) and the faces those name, so each opens from the
// hand-off's file URL with no failed request: the faces are copied into
// fonts/ and the copy of tokens.css names them there.
if (flat) fs.copyFileSync(path.join(designs, 'build-brief.md'), path.join(target, 'build-brief.md'))
if (flat) {
    const mk = (d) => fs.mkdirSync(path.join(target, d), { recursive: true })
    mk('prototypes'), mk('mockups'), mk('fonts')
    for (const f of fs.readdirSync(path.join(designs, 'prototypes'))) if (f.endsWith('.html')) fs.copyFileSync(path.join(designs, 'prototypes', f), path.join(target, 'prototypes', f))
    for (const f of ['frame.css', 'system.css']) fs.copyFileSync(path.join(designs, 'mockups', f), path.join(target, 'mockups', f))
    const editor = path.resolve(designs, '../../../src/typescript/markdown-editor')
    const faces = { 'fonts/SourceSerif4-VariableFont_opsz,wght.ttf': 'SourceSerif4-VariableFont_opsz,wght.ttf', 'fonts/SourceSerif4-Italic-VariableFont_opsz,wght.ttf': 'SourceSerif4-Italic-VariableFont_opsz,wght.ttf', 'public/fonts/UbuntuMonoNerdFontPropo-Regular.ttf': 'UbuntuMonoNerdFontPropo-Regular.ttf' }
    let tokens = fs.readFileSync(path.join(designs, 'mockups', 'tokens.css'), 'utf8')
    for (const [from, to] of Object.entries(faces)) {
        fs.copyFileSync(path.join(editor, from), path.join(target, 'fonts', to))
        tokens = tokens.replace(`../../../../src/typescript/markdown-editor/${from}`, `../fonts/${to}`)
    }
    fs.writeFileSync(path.join(target, 'mockups', 'tokens.css'), tokens)
}
console.log('wrote', path.join(target, 'index.html'), flat ? `and ${fs.readdirSync(shots).filter((f) => f.endsWith('.png')).length} PNGs` : '')
