// SPDX-License-Identifier: AGPL-3.0-only
// ==============================================================================
// Acceptance (mission 3, live-components): items 2 and 5a, one matrix
// ==============================================================================
//
// Written by the acceptance passes without reading the stream's code: each
// scenario does what the maintainer would do with two browsers (`?ws`, and
// `?join&ws` pasting the link) and asserts what each side shows; what the
// pages read is kept for the record in `tmp/accept/<browser>/<name>.json`.
//
// One file for the stream (operator message m8): the first pass
// (`accept-live-components.scenario.mjs` and its table
// `accept-components.mjs`) and the second (`accept2-live-components`), in
// git history, folded here, the components table inline. Deduplicated:
//
// - every component (the table below), suggested (✓ then ×) and live (both
//   ways): pass 1's `accept-c-suggest-*` / `accept-c-live-*`. Pass 1's
//   one-sided `accept-probe-c-*` (the maker's own Markdown and drawing) are
//   folded into `accept-c-live-*` (the maker's own side is checked there
//   now); pass 2's `accept2-rich-*` (a rich suggestion drawn as itself on
//   both sides) into `accept-c-suggest-*` (`rich` in the table: the peer's
//   own drawing checked too), with ogp.me, the one rich case the table did
//   not have, added to it (`link-preview-ogp`);
// - the suggestion controls (item 2): pass 1's `accept-controls-*` and
//   pass 2's pill places (`accept2-pill-*`), each at both widths; the
//   themes (light and dark) differ only in pictures, so each family runs
//   one theme per width (controls: light 1400, dark 1000; pill: dark 1400,
//   light 1000) instead of all four;
// - wrapped suggested words reached by keys: pass 2's `accept2-controls-wrap`,
//   `-wrap-probe` and `-wrap-one-*` (kept: each starts from another place);
// - a replacement accepted: pass 1's `accept-replace-1400` (the 1000 one
//   asserted the same on a line that does not wrap; dropped);
// - the front matter: pass 2's `accept2-frontmatter` (seen, ✓ by keys,
//   accepted) over pass 1's `accept-frontmatter-suggested` (seen; dropped);
// - Enter inside one's own suggestion: pass 2 (`accept2-enter-*`), which
//   also covers pass 1's `accept-list-items-suggested` (two items after
//   item 3, accepted; it asserted nothing; dropped);
// - fences pasted on both sides: pass 2's six (`accept2-fences-*`: who
//   first, before or after, the same language) cover pass 1's
//   `accept-fence-split-caret-in-fence` and `-reverse`; pass 1's
//   `-caret-in-heading`, `-no-peer-fence` and `accept-fence-plus-tab` are
//   distinct and kept;
// - file-named fences: pass 1's `accept-file-suggested` (now asserting the
//   file is offered after ✓) and `accept-file-exists-*`;
// - a hostile Can-edit peer naming hidden or outside paths: pass 1's four
//   targets, with pass 2's stricter search (the peer's text nowhere in the
//   host's storage); pass 2's "the host is told" for its two targets;
// - dropped as records only (logging, no assertion): `accept-probe2`,
//   `accept-probe-fence-host`, `accept-keys-probe`.
//
// No sleeps (m8): after a person's step the scenario waits for the state
// that says it is done (lib.mjs `t.settled`: both editors idle and holding
// the same changes; `drawn`, `selectionRead`, the menus), then asserts.

import fs from 'node:fs'
import path from 'node:path'
import { typeKeys, answered, drawn, frames, idle, markdownOf, pasteIntoNote, ready, selectionRead, sharedPair, stateOf, suggestedTextOf, suggestionBarsOf, textOf, typeAt, waitFor, warmPreview } from './lib.mjs'

const OUT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', 'tmp', 'accept')

// ------------------------------------------------------------------------------
// Reading
// ------------------------------------------------------------------------------

/** Save what the pages read for the record. */
function dump(t, name, data) {
    const dir = path.join(OUT, t.browser)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, `${name}.json`), JSON.stringify(data, null, 2))
}

const uid = () => Math.random().toString(36).slice(2, 6)
const norm = (md) => md.replace(/ /g, ' ').replace(/\n\s*\n/g, '\n\n').trim()
const pendingOf = (page) => page.locator('.ezco-mde-body .ezco-mde-suggestion-pending, .ezco-mde-body .is-pending').count()
const countOf = (page, sel) => page.locator('.ezco-mde-body').first().locator(sel).count()
/** A visible element in the note matching `sel` (drawn, height > 0). */
const visibleCount = (page, sel) => page.evaluate((s) => [...document.querySelectorAll('.ezco-mde-body ' + s)].filter((e) => e.getBoundingClientRect().height > 0).length, sel)

/** The note's blocks as an outline (tags and classes, a little text), to
 *  read what each side draws without knowing the editor's insides. */
const outlineOf = (page) =>
    page.evaluate(() => {
        const walk = (el, depth) => {
            if (depth > 6) return ''
            const cls = [...el.classList].filter((c) => !c.startsWith('ProseMirror-')).slice(0, 3).join('.')
            const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).join(' ').slice(0, 40)
            const head = `${'  '.repeat(depth)}${el.tagName.toLowerCase()}${cls ? '.' + cls : ''}${el.dataset.suggestion ? '[s=' + el.dataset.suggestion + ']' : ''}${own ? ' "' + own + '"' : ''}`
            if (el.classList.contains('cm-editor')) return head + ' {code: ' + JSON.stringify(el.querySelector('.cm-content')?.textContent?.slice(0, 60)) + '}'
            return [head, ...[...el.children].map((c) => walk(c, depth + 1))].filter(Boolean).join('\n')
        }
        const body = document.querySelector('.ezco-mde-body .ProseMirror') ?? document.querySelector('.ezco-mde-body')
        return walk(body, 0)
    })

/** Where this page's caret is: position, its parents' node types. */
const caretWhere = (page) =>
    page.evaluate(() => {
        const $h = window.editor.state.selection.$head
        const types = []
        for (let d = $h.depth; d >= 0; d--) types.push($h.node(d).type.name)
        return { pos: $h.pos, types, text: $h.parent.textContent.slice(-30) }
    })

/** Which element holds the focus, in words. */
const focusOf = (page) =>
    page.evaluate(() => {
        const a = document.activeElement
        return `${a?.tagName?.toLowerCase()}.${[...(a?.classList ?? [])].join('.')}${a?.getAttribute('title') ? ` "${a.getAttribute('title').slice(0, 60)}"` : ''}`
    })

/** The note's Markdown after the shared list (what the scenario added). */
const tailOf = async (page) => {
    const md = await markdownOf(page)
    const i = md.indexOf("tints each writer's text.")
    return i < 0 ? md : md.slice(i + "tints each writer's text.".length).replace(/^\n+/, '')
}

/** Every visible set of controls: its box, the element drawn at its
 *  middle (what a click there would hit), and the block it stands in. */
const controlsGeometry = (page) =>
    page.evaluate(() =>
        [...document.querySelectorAll('.ezco-mde-body .ezco-mde-suggestion-controls')].map((c) => {
            const r = c.getBoundingClientRect()
            const box = (q) => q && { x: Math.round(q.x), y: Math.round(q.y), w: Math.round(q.width), h: Math.round(q.height) }
            const hit = document.elementFromPoint(r.x + r.width / 4, r.y + r.height / 2)
            const block = c.closest('p, li, td, th, blockquote, [class*=callout], pre, div[data-suggestion]')
            return {
                box: box(r),
                hit: !hit ? null : c.contains(hit) ? 'the controls' : `${hit.tagName.toLowerCase()}.${[...hit.classList].join('.')}`,
                block: block ? `${block.tagName.toLowerCase()}.${[...block.classList].slice(0, 3).join('.')}` : null,
                blockBox: box(block?.getBoundingClientRect()),
            }
        }),
    )

/** What the suggested region draws: the classes of the elements inside
 *  anything marked as suggested (to read "is it drawn as itself"). */
const suggestedDrawing = (page) =>
    page.evaluate(() => {
        const marked = [...document.querySelectorAll('.ezco-mde-body [data-suggestion]:not(.ezco-mde-suggestion-controls)')]
        const kinds = new Set()
        for (const m of marked) {
            for (const e of [m, ...m.querySelectorAll('*')]) {
                const c = [...e.classList].find((x) => /katex|math|embed|card|preview|youtube|player|iframe|callout|fence/.test(x))
                if (c) kinds.add(c)
                if (e.tagName === 'IFRAME' || e.tagName === 'IMG') kinds.add(e.tagName.toLowerCase())
            }
        }
        return { marked: marked.length, kinds: [...kinds].slice(0, 20), text: marked.map((m) => m.textContent).join(' | ').slice(0, 300) }
    })

/** Every file in this origin's OPFS whose path matches `src`, with the
 *  start of its text (read only, for the record). */
const opfsFind = (page, src) =>
    page.evaluate(async (src) => {
        const re = new RegExp(src)
        const out = []
        const walk = async (dir, at) => {
            for await (const [name, handle] of dir.entries()) {
                const p = `${at}/${name}`
                if (handle.kind === 'directory') await walk(handle, p)
                else if (re.test(p)) {
                    const f = await handle.getFile()
                    out.push({ path: p, size: f.size, text: (await f.text()).slice(0, 200) })
                }
            }
        }
        await walk(await navigator.storage.getDirectory(), '')
        return out
    }, src)

/** A shot of the region around the first controls (acceptance runs only). */
async function clip(t, page, name, { above = 140, below = 120 } = {}) {
    const file = await t.shot(page, name)
    if (!file) return null
    const controls = page.locator('.ezco-mde-suggestion-controls').first()
    if (!(await controls.count())) return file
    await controls.scrollIntoViewIfNeeded().catch(() => {})
    const box = await controls.boundingBox().catch(() => null)
    if (!box) return file
    const vp = page.viewportSize()
    const x = Math.max(0, box.x - 600)
    const y = Math.max(0, box.y - above)
    await page.screenshot({ path: file.replace(/\.png$/, '-clip.png'), clip: { x, y, width: Math.min(800, vp.width - x), height: Math.min(above + below, vp.height - y) } })
    return file
}

// ------------------------------------------------------------------------------
// Waiting (no clock: the state that says the step is done)
// ------------------------------------------------------------------------------

/** What one side did has reached the other and is drawn there: both idle,
 *  holding the same changes (`settled`), and two frames on each for the
 *  redraws a change schedules (suggestion groups, carets). */
async function arrived(t, a, b, ms = 15_000) {
    await t.settled([a, b], ms)
    await Promise.all([frames(a), frames(b)])
}

/** Until a menu of `cls` stands (`label` among its text when given). */
const menuOf = (page, cls, label = null, ms = 5000) =>
    waitFor(page, () => page.evaluate(([c, want]) => [...document.querySelectorAll(c)].some((m) => m.getBoundingClientRect().height > 0 && (!want || m.textContent.toLowerCase().includes(want.toLowerCase()))), [cls, label]), ms, `the menu ${cls}${label ? ` with "${label}"` : ''}`)
const menuOfGone = (page, cls, ms = 5000) =>
    waitFor(page, () => page.evaluate((c) => ![...document.querySelectorAll(c)].some((m) => m.getBoundingClientRect().height > 0), cls), ms, `the menu ${cls} to close`)

/** The slash menu (not the callout's kinds, which share its class). */
const SLASH = '.ezco-mde-slash-menu:not(.ezco-mde-callout-menu)'

/** The slash command `name`: typed, its row offered, Enter, the menu gone. */
async function slash(page, name) {
    await typeKeys(page, '/' + name)
    await menuOf(page, SLASH, name)
    await page.keyboard.press('Enter')
    await menuOfGone(page, SLASH)
    await drawn(page)
}

/** Press every ✓ (or ×) the host shows, one at a time, each press seen
 *  (a set of controls fewer), then both sides in step. */
async function pressAll(t, page, other, which) {
    let n = 0
    for (; n < 8; n++) {
        const b = page.locator(`.ezco-mde-suggestion-controls .is-${which}`).first()
        const before = await countOf(page, '.ezco-mde-suggestion-controls')
        if (!before) break
        await b.click()
        await waitFor(page, async () => (await countOf(page, '.ezco-mde-suggestion-controls')) < before, 5000, `the ${which} taken`).catch((e) => t.log(e.message))
        await idle(page).catch((e) => t.log(e.message))
    }
    // A rejection is no change the other side holds: wait for idle there,
    // not for the change counts to meet.
    await Promise.all([idle(page), idle(other)]).catch((e) => t.log(e.message))
    await Promise.all([frames(page), frames(other)])
    return n
}

// ------------------------------------------------------------------------------
// Acting
// ------------------------------------------------------------------------------

/** typeAt with nothing typed, once the editor is idle; retried when the
 *  note redraws under it (as the share settles) and detaches the element. */
async function clickEnd(page, locator) {
    for (let i = 0; ; i++) {
        await idle(page)
        try {
            await typeAt(page, locator, '')
            return await selectionRead(page)
        } catch (error) {
            if (i > 4) throw error
            await frames(page)
        }
    }
}

/** Click at the end of the list's third item, as the maintainer did. */
const endOfItem3 = (page) => clickEnd(page, page.locator('.ezco-mde-body ol > li').nth(2).locator('p').last())

/** A new paragraph after the shared note's list (End of item 3, Enter,
 *  Enter on the empty item leaves the list). */
async function newBlockAfterList(page) {
    await endOfItem3(page)
    await page.keyboard.press('Enter')
    await page.keyboard.press('Enter')
    await drawn(page)
}

/** ↑ from the title's start into the front matter; whether it got there. */
async function intoFrontMatter(page) {
    await clickEnd(page, page.locator('.ezco-mde-body h1').first())
    await pressRead(page, 'Home')
    for (let i = 0; i < 3; i++) {
        await pressRead(page, 'ArrowUp')
        if ((await caretWhere(page)).types[0] === 'frontMatter') return true
    }
    return false
}

/** Press `key` and wait until the editor has read where it put the caret:
 *  the state's head moved, or the DOM's selection agrees with it
 *  (`selectionRead`). In Firefox the front matter's hidden text (a
 *  decoration over it, a widget in its place) never maps back to the
 *  head, so a moved head is the sign there. Then two frames. */
async function pressRead(page, key) {
    const head = () => page.evaluate(() => window.editor.state.selection.head)
    const from = await head()
    await page.keyboard.press(key)
    // Either sign will do; the wait fails only if neither comes.
    await Promise.any([
        waitFor(page, async () => (await head()) !== from, 3000, `${key} to move the caret`),
        selectionRead(page),
    ])
    await frames(page)
}

/** A file-named fence by /code: the field takes the name, Enter, a click
 *  into the code (Enter on "Create new file" names the fence but leaves the
 *  focus in the field), then the text typed into it. */
async function fileFence(t, page, name, text) {
    await slash(page, 'code')
    await waitFor(page, () => page.evaluate(() => !!document.activeElement?.classList.contains('cm-toolbar-input')), 5000, 'the fence’s field to take the focus')
    await t.shot(page, 'code-made')
    await typeKeys(page, name)
    // The dropdown has answered the name (a row naming it).
    await waitFor(page, () => page.evaluate((n) => [...document.querySelectorAll('.cm-search-result-label')].some((r) => r.textContent.includes(n)), name), 5000, 'the dropdown to offer the name').catch((e) => t.log(e.message))
    await t.shot(page, 'named')
    await page.keyboard.press('Enter')
    await drawn(page)
    t.log('focus after name', await focusOf(page))
    await page.locator('.ezco-mde-body .cm-content').last().click()
    await waitFor(page, () => page.evaluate(() => !!document.activeElement?.classList.contains('cm-content')), 3000, 'the caret in the code')
    await typeKeys(page, text)
}

/** The rows the title bar's field offers for `query`. */
async function paletteRows(page, query) {
    const field = page.locator('.mac-titlebar .cm-toolbar-input').first()
    await field.click()
    await page.keyboard.press('Control+KeyA')
    await typeKeys(page, query)
    const rows = () => page.evaluate(() => [...document.querySelectorAll('.cm-search-result-label')].map((r) => r.textContent))
    // Answered: a row naming what was typed (a file, or "Create new file").
    await answered(page)
    return rows()
}

/** Open `name` in the host by the title bar and read what it shows (the
 *  code editor's text for a code file, the note's Markdown otherwise). */
async function openAndRead(t, page, name, label) {
    await page.keyboard.press('Escape')
    const before = await page.evaluate(() => window.editor.storage.persistence.options.filepath)
    const rows = await paletteRows(page, name)
    await t.shot(page, `${label}-search`)
    await page.keyboard.press('Enter')
    await waitFor(page, () => page.evaluate((b) => window.editor.storage.persistence.options.filepath !== b, before), 10_000, `${name} to open`).catch((e) => t.log(e.message))
    await idle(page)
    await frames(page)
    await t.shot(page, `${label}-open`)
    const shown = await page.evaluate(() => ({ title: document.querySelector('.mac-titlebar .cm-toolbar-input')?.value, code: [...document.querySelectorAll('.cm-content')].map((c) => c.innerText).join('\n---\n').slice(0, 600), md: window.editor?.storage?.markdown?.getMarkdown?.().slice(0, 600) }))
    return { rows, shown }
}

/** The viewport (and the theme, by the title bar's toggle) of both sides. */
async function viewOf(host, peer, width, theme) {
    for (const page of [host, peer]) {
        await page.setViewportSize({ width, height: 900 })
        if (theme === 'dark') await page.locator('.theme-toggle button[aria-label="Dark"]').click()
        await frames(page)
    }
}

// ------------------------------------------------------------------------------
// The components, each as a person makes it
// ------------------------------------------------------------------------------
//
// Keystrokes from an empty paragraph after the shared note's list. `md` a
// pattern its Markdown must hold, `sel` what the other side must draw (a
// CSS selector inside the note), `suggestedSel` what a suggestion of it is
// drawn as when not `sel`, `grows: false` when it adds no block, `known`
// when the base draws nothing for it, `rich` when its suggestion must be
// drawn as itself on both sides (pass 2's rich cases), `textIn: 'alt'` when
// its text is an image's alt. `u` makes each run's text fresh.

const type = (page, text) => typeKeys(page, text)
const press = (page, key) => page.keyboard.press(key)

export const components = [
    { id: 'bullet-d1', md: /^- Alpha \w+\n- Beta/m, sel: 'ul li', make: async (p, u) => { await type(p, `- Alpha ${u}`); await press(p, 'Enter'); await type(p, 'Beta') } },
    { id: 'bullet-d2', md: /^- Alpha \w+\n\s+- Nested/m, sel: 'ul ul li, ul li ul', make: async (p, u) => { await type(p, `- Alpha ${u}`); await press(p, 'Enter'); await press(p, 'Tab'); await type(p, 'Nested beta') } },
    { id: 'ordered-d1', md: /^1[.)] One \w+\n2[.)] Two/m, sel: 'ol li', make: async (p, u) => { await type(p, `1. One ${u}`); await press(p, 'Enter'); await type(p, 'Two') } },
    { id: 'ordered-d2', md: /^1[.)] One \w+\n\s+1[.)] Nested/m, sel: 'ol ol li', make: async (p, u) => { await type(p, `1. One ${u}`); await press(p, 'Enter'); await press(p, 'Tab'); await type(p, 'Nested two') } },
    { id: 'task-d1', md: /^[-*] \[ \] Todo \w+\n[-*] \[ \] Second/m, sel: 'input[type=checkbox]', make: async (p, u) => { await type(p, `- [ ] Todo ${u}`); await press(p, 'Enter'); await type(p, 'Second todo') } },
    { id: 'task-d2', md: /^[-*] \[ \] Parent \w+\n\s+[-*] \[ \] Child/m, sel: 'li li input[type=checkbox]', make: async (p, u) => { await type(p, `- [ ] Parent ${u}`); await press(p, 'Enter'); await press(p, 'Tab'); await type(p, 'Child todo') } },
    { id: 'lettered-d1', md: /^a\. Alpha \w+\nb\. Beta/m, sel: 'ol li', make: async (p, u) => { await type(p, `a. Alpha ${u}`); await press(p, 'Enter'); await type(p, 'Beta') } },
    { id: 'lettered-d2', md: /^a\. Alpha \w+\n\s+(1|a)\. Nested/m, sel: 'ol ol li', make: async (p, u) => { await type(p, `a. Alpha ${u}`); await press(p, 'Enter'); await press(p, 'Tab'); await type(p, 'Nested beta') } },
    { id: 'list-in-quote', md: /^> - Quoted item \w+/m, sel: 'blockquote li', make: async (p, u) => { await type(p, '> '); await type(p, `- Quoted item ${u}`) } },
    { id: 'heading', md: /^## Heading \w+/m, sel: 'h2', make: async (p, u) => { await type(p, `## Heading ${u}`) } },
    { id: 'quote', md: /^> Quoted \w+/m, sel: 'blockquote', make: async (p, u) => { await type(p, `> Quoted ${u}`) } },
    {
        id: 'callout',
        md: /^> \[!\w+\]/m,
        sel: '[data-callout], .callout, [class*=callout]',
        make: async (p, u) => {
            await slash(p, 'callout')
            // The kinds' menu, then Enter on the first kind.
            await menuOf(p, '.ezco-mde-callout-menu')
            await press(p, 'Enter')
            await menuOfGone(p, '.ezco-mde-callout-menu')
            await drawn(p)
            await type(p, `Callout body ${u}`)
        },
    },
    { id: 'callout-fold', md: /^> \[!note\]- Folded \w+/m, sel: '[data-callout], .callout, [class*=callout]', make: async (p, u) => { await type(p, '> '); await type(p, `[!note]- Folded ${u}`) } },
    // A suggested fence is a card (a widget runs no CodeMirror), by design.
    { id: 'code-lang', md: /^```ts\nconst \w+ = 1\n```/m, sel: '.cm-editor', suggestedSel: '.ezco-mde-suggestion-fence', make: async (p, u) => { await pasteIntoNote(p, '```ts\nconst ' + u + ' = 1\n```') } },
    { id: 'code-two', md: /^```ts\nconst \w+ = 1\n```\n+```py\nprint\(2\)\n```/m, sel: '.cm-editor', suggestedSel: '.ezco-mde-suggestion-fence', make: async (p, u) => { await pasteIntoNote(p, '```ts\nconst ' + u + ' = 1\n```\n```py\nprint(2)\n```') } },
    {
        id: 'table',
        md: /^\|.*\|\n\|\s*:?-+/m,
        sel: 'table',
        make: async (p, u) => {
            await slash(p, 'table')
            await waitFor(p, async () => (await caretWhere(p)).types.some((x) => /table(Cell|Header)/.test(x)), 3000, 'the caret in the table')
            await type(p, `Cell ${u}`)
        },
    },
    {
        id: 'math-block',
        rich: '.katex-display, .katex',
        md: /\$\$[\s\S]*E = mc\^2[\s\S]*\$\$/,
        sel: '.katex, [class*=math]',
        make: async (p, u) => {
            await type(p, `Formula ${u}`)
            await press(p, 'Enter')
            await slash(p, 'math')
            await type(p, 'E = mc^2')
        },
    },
    // The block exists already: a suggested property is a card after it,
    // and accepting it adds no block.
    { id: 'front-matter', start: 'frontmatter', md: /^tags: shared-\w+$/m, sel: '.ezco-mde-front-matter', suggestedSel: '.ezco-mde-suggestion-properties', grows: false, make: async (p, u) => { await press(p, 'End'); await press(p, 'Enter'); await type(p, `tags: shared-${u}`); await press(p, 'Escape') } },
    { id: 'link', md: /\[Example \w+\]\(https:\/\/example\.com\/\w+\)/, sel: 'a[href*="example.com"]', make: async (p, u) => { await type(p, `See [Example ${u}](https://example.com/${u}) here`) } },
    // The peer (`?join`) holds only the shared note: `[[READ` and Enter
    // links `READ` (its menu offers no README), whoever types it.
    {
        id: 'wikilink',
        md: /\[\[READ/,
        sel: '[class*=wikilink], a',
        make: async (p, u) => {
            await type(p, `Read ${u} `)
            await type(p, '[[READ')
            await menuOf(p, '.ezco-mde-wikilink-menu')
            await press(p, 'Enter')
            await drawn(p)
        },
    },
    { id: 'link-preview', md: /^<?https:\/\/example\.org\/\w+>?$/m, sel: 'a, [class*=preview], [class*=card]', make: async (p, u) => { await type(p, `https://example.org/${u}`); await press(p, 'Enter') } },
    // Pass 2's one rich case the table lacked: a page whose preview is
    // fetched (the dev server's `/__preview`), drawn as its card. The page
    // is the harness's own (`PREVIEW_FIXTURE` in link-preview-server.ts:
    // the dev server answers it from a page it serves on loopback), so the
    // case is the editor's alone; https://ogp.me/ through this machine's
    // proxy timed out now and then. The real network's one case is
    // `finish-preview-real-network` (slow: not in the default gate).
    { id: 'link-preview-ogp', warm: 'https://preview.example.com/', rich: '[class*=preview], [class*=card]', md: /^<?https:\/\/preview\.example\.com\/>?$/m, sel: 'a[href="https://preview.example.com/"]', make: async (p, u) => { await type(p, `Page ${u}`); await press(p, 'Enter'); await type(p, 'https://preview.example.com/'); await press(p, 'Enter') } },
    { id: 'embed-youtube', rich: 'iframe, [class*=embed], [class*=player], [class*=card]', md: /^<?https:\/\/www\.youtube\.com\/watch\?v=\w+>?$/m, sel: '[class*=embed], [class*=card]', make: async (p, u) => { await type(p, `https://www.youtube.com/watch?v=dQw4${u}`); await press(p, 'Enter') } },
    { id: 'embed-two', md: /youtube\.com\/watch\?v=a\w+>?\n+<?https:\/\/vimeo\.com\/\d+/m, sel: '[class*=embed], [class*=card]', make: async (p, u) => { await type(p, `https://www.youtube.com/watch?v=a${u}`); await press(p, 'Enter'); await type(p, 'https://vimeo.com/76979871'); await press(p, 'Enter') } },
    // A URL in a list item gets no card in the note itself (the base,
    // recorded in the acceptance pass): nothing to draw for its suggestion.
    { id: 'embed-in-list', known: 'a URL in a list item gets no card, suggested or not (the base)', md: /^[-*] <?https:\/\/www\.youtube\.com\/watch\?v=b\w+/m, sel: 'li [class*=embed], li [class*=card]', make: async (p, u) => { await type(p, `- https://www.youtube.com/watch?v=b${u}`); await press(p, 'Enter') } },
    { id: 'embed-note', rich: '[class*=embed]', md: /^!\[\[README\.md\]\]/m, sel: '[class*=embed]', make: async (p, u) => { await type(p, `Embedded ${u}`); await press(p, 'Enter'); await pasteIntoNote(p, '![[README.md]]') } },
    // An image's text is its alt.
    { id: 'image', md: /!\[Logo \w+\]\(https:/, sel: 'img', textIn: 'alt', make: async (p, u) => { await pasteIntoNote(p, `![Logo ${u}](https://upload.wikimedia.org/wikipedia/commons/4/47/PNG_transparency_demonstration_1.png)`) } },
    { id: 'footnote', md: /\[\^1\][\s\S]*\[\^1\]: /, sel: 'sup, [class*=footnote]', make: async (p, u) => { await type(p, `Claim ${u}[^1]`); await press(p, 'Enter'); await type(p, '[^1]: The source.') } },
    { id: 'math', rich: '.katex', md: /\$x\^2\$/, sel: '.katex, [class*=math]', make: async (p, u) => { await type(p, `Area ${u} is $x^2$ here`) } },
    { id: 'divider', md: /^(---|\*\*\*|___)$/m, sel: 'hr', make: async (p, u) => { await type(p, `Above ${u}`); await press(p, 'Enter'); await type(p, '---'); await drawn(p); await press(p, 'Enter'); await type(p, 'Below') } },
    { id: 'marks', md: /\*\*bold\*\* \*italic\* ~~strike~~ `code`/, sel: 'strong, em, s, del, code', make: async (p, u) => { await type(p, `Marks ${u} **bold** *italic* ~~strike~~ \`code\` end`) } },
    // Final acceptance pass (2026-10-31): what the table did not have yet.
    // A third depth, a checked task, a
    // third-level heading, a table's second cell reached by Tab.
    { id: 'final-bullet-d3', md: /^- Top \w+\n\s+- Middle\n\s+- Deepest/m, sel: 'ul ul ul li', make: async (p, u) => { await type(p, `- Top ${u}`); await press(p, 'Enter'); await press(p, 'Tab'); await type(p, 'Middle'); await press(p, 'Enter'); await press(p, 'Tab'); await type(p, 'Deepest') } },
    { id: 'final-task-checked', md: /^[-*] \[x\] Done \w+/m, sel: 'input[type=checkbox]', make: async (p, u) => { await type(p, `- [x] Done ${u}`) } },
    { id: 'final-heading-3', md: /^### Small \w+/m, sel: 'h3', make: async (p, u) => { await type(p, `### Small ${u}`) } },
    {
        id: 'final-table-tab',
        md: /Cell \w+\s*\|\s*Next \w+/,
        sel: 'table',
        make: async (p, u) => {
            await slash(p, 'table')
            await waitFor(p, async () => (await caretWhere(p)).types.some((x) => /table(Cell|Header)/.test(x)), 3000, 'the caret in the table')
            await type(p, `Cell ${u}`)
            await press(p, 'Tab')
            await drawn(p)
            await type(p, `Next ${u}`)
        },
    },
]

/** Where a component is made: after the list, or in the front matter. */
async function startFor(page, c) {
    // A page whose preview is fetched: fetched once first (`warmPreview`).
    if (c.warm && !(await warmPreview(page, c.warm))) throw new Error(`the dev server fetched no preview of ${c.warm}`)
    if (c.start === 'frontmatter') {
        if (!(await intoFrontMatter(page))) throw new Error('↑ from the title did not reach the front matter')
        return
    }
    await newBlockAfterList(page)
}

/** Read what a side holds for the record. */
async function read(page, c) {
    return { tail: await tailOf(page), fm: c.start === 'frontmatter' ? (await markdownOf(page)).slice(0, 120) : undefined, count: await countOf(page, c.sel), bars: (await suggestionBarsOf(page)).length, pending: await pendingOf(page) }
}

const mdOf = async (page, c) => (c.start === 'frontmatter' ? (await markdownOf(page)).slice(0, 200) : await tailOf(page))

// ------------------------------------------------------------------------------
// The matrix
// ------------------------------------------------------------------------------

export const scenarios = []

// Item 5a: every component, suggested (✓, then ×) and live (both ways).
for (const c of components) {
    scenarios.push({
        name: `accept-c-suggest-${c.id}`,
        tags: ['accept', 'matrix', 'suggest'],
        async run(t) {
            const { host, peer } = await sharedPair(t, 'comment')
            const before = { host: await countOf(host, c.sel), peer: await countOf(peer, c.sel), drawn: await countOf(host, c.suggestedSel ?? c.sel), richHost: c.rich ? await visibleCount(host, c.rich) : 0, richPeer: c.rich ? await visibleCount(peer, c.rich) : 0 }
            const u1 = uid()
            t.step(`peer suggests ${c.id}`)
            await startFor(peer, c)
            await c.make(peer, u1)
            await arrived(t, host, peer)
            await t.within(host, async () => (await suggestionBarsOf(host)).length >= 1, 5000, 'the host shows ✓/× for the suggestion')
            await t.shots('suggested')
            const sug = { host: await read(host, c), peer: await read(peer, c), suggested: await suggestedTextOf(host), outline: (await outlineOf(host)).split('\n').filter((l) => /suggest/.test(l) || /\[s=/.test(l)).slice(0, 12) }
            const drawnNow = await countOf(host, c.suggestedSel ?? c.sel)
            sug.drawnAsKind = drawnNow > before.drawn
            const inAlt = c.textIn === 'alt' && (await host.evaluate((u) => [...document.querySelectorAll('.ezco-mde-body [data-suggestion] img')].some((img) => img.alt.includes(u)), u1))
            t.expect(sug.suggested.includes(u1) || inAlt || JSON.stringify(sug.outline).includes(u1) || c.id === 'front-matter' || c.id === 'link-preview-ogp', `the host shows the suggested text (${u1})`)
            if (c.known) t.log(`not drawn as ${c.sel}: ${c.known}`)
            else t.expect(sug.drawnAsKind, `the host draws the suggestion as ${c.suggestedSel ?? c.sel} (count ${before.drawn} → ${drawnNow})`)
            if (c.rich) {
                // Pass 2: drawn as itself on both sides, the suggester's caret
                // moved away from it (a person moves on).
                await peer.locator('.ezco-mde-body h1').first().click()
                await drawn(peer)
                // A card is drawn once its preview is fetched: no fetch in
                // flight on either side first.
                await Promise.all([idle(host), idle(peer)]).catch((e) => t.log(e.message))
                await t.within(host, async () => (await visibleCount(host, c.rich)) > before.richHost, 5000, `the host draws the suggested ${c.id} as itself (${c.rich})`)
                await t.within(peer, async () => (await visibleCount(peer, c.rich)) > before.richPeer, 5000, `the peer draws its own suggested ${c.id} as itself`)
                sug.drawing = { host: await suggestedDrawing(host), peer: await suggestedDrawing(peer) }
            }
            t.step('host accepts')
            const accepted = await pressAll(t, host, peer, 'accept')
            await arrived(t, host, peer)
            await t.shots('accepted')
            const acc = { host: await read(host, c), peer: await read(peer, c), hostMd: await mdOf(host, c), peerMd: await mdOf(peer, c) }
            t.expect(c.md.test(acc.hostMd), `accepted, the host's Markdown holds ${c.md}`)
            if (c.id !== 'link-preview-ogp') t.expect(acc.hostMd.includes(u1), `accepted, the host's Markdown holds ${u1}`)
            t.eq(norm(acc.peerMd), norm(acc.hostMd), 'accepted, both sides hold the same Markdown')
            if (!c.known && c.grows !== false) t.expect(acc.host.count > before.host, `accepted, the host draws ${c.sel}`)
            await t.within(peer, async () => (await pendingOf(peer)) === 0, 5000, 'accepted, nothing pending on the peer')
            if (c.id === 'link-preview-ogp') {
                // Once is enough for a fetched page: the rejection round is
                // the table's `link-preview`.
                dump(t, `suggest-${c.id}`, { u1, before, sug, accepted, acc })
                return
            }
            t.step('peer suggests it again; host rejects')
            const u2 = uid()
            await startFor(peer, c)
            await c.make(peer, u2)
            await arrived(t, host, peer)
            await t.within(host, async () => (await suggestionBarsOf(host)).length >= 1, 5000, 'the second suggestion’s ✓/× on the host')
            await t.shots('suggested-again')
            const sug2 = { host: await read(host, c), suggested: await suggestedTextOf(host) }
            const rejected = await pressAll(t, host, peer, 'reject')
            await t.within(peer, async () => !(await mdOf(peer, c)).includes(u2), 5000, `rejected, the peer's Markdown lacks ${u2}`)
            await t.shots('rejected')
            const rej = { hostMd: await mdOf(host, c), peerMd: await mdOf(peer, c), host: await read(host, c), peer: await read(peer, c) }
            t.expect(!rej.hostMd.includes(u2), `rejected, the host's Markdown lacks ${u2}`)
            t.expect(rej.hostMd.includes(u1), 'rejected, the accepted first one stays on the host')
            dump(t, `suggest-${c.id}`, { u1, u2, before, sug, accepted, acc, sug2, rejected, rej })
        },
    })
    scenarios.push({
        name: `accept-c-live-${c.id}`,
        tags: ['accept', 'matrix', 'live'],
        async run(t) {
            const { host, peer } = await sharedPair(t, 'edit')
            const before = { host: await countOf(host, c.sel), peer: await countOf(peer, c.sel) }
            const u1 = uid()
            t.step(`peer makes ${c.id} live`)
            await startFor(peer, c)
            await c.make(peer, u1)
            await arrived(t, host, peer)
            await t.shots('peer-made')
            const one = { hostMd: await mdOf(host, c), peerMd: await mdOf(peer, c), host: await read(host, c), peer: await read(peer, c) }
            // Pass 1's probes: the maker's own note holds and draws it.
            t.expect(c.md.test(one.peerMd), `the peer's own Markdown holds ${c.md}`)
            if (!c.known && c.grows !== false) t.expect(one.peer.count > before.peer, `the peer draws its own ${c.sel}`)
            t.expect(c.md.test(one.hostMd) && (one.hostMd.includes(u1) || c.id === 'link-preview-ogp'), `the host's Markdown holds the peer's ${c.id}`)
            t.eq(norm(one.hostMd), norm(one.peerMd), 'peer → host: the same Markdown')
            if (c.known) t.log(`not drawn as ${c.sel}: ${c.known}`)
            else if (c.grows !== false) await t.within(host, async () => (await countOf(host, c.sel)) > before.host, 5000, `the host draws ${c.sel}`)
            t.expect(one.host.bars === 0, 'no suggestion controls for a live edit')
            t.step(`host makes ${c.id}`)
            const u2 = uid()
            const mid = { host: await countOf(host, c.sel), peer: await countOf(peer, c.sel) }
            await startFor(host, c)
            await c.make(host, u2)
            await arrived(t, host, peer)
            await t.shots('host-made')
            const two = { hostMd: await mdOf(host, c), peerMd: await mdOf(peer, c), host: await read(host, c), peer: await read(peer, c) }
            if (c.id !== 'link-preview-ogp') t.expect(two.peerMd.includes(u2), `the peer's Markdown holds the host's ${c.id}`)
            t.eq(norm(two.peerMd), norm(two.hostMd), 'host → peer: the same Markdown')
            if (!c.known && c.grows !== false) {
                t.expect(two.host.count > mid.host, `the host draws its own ${c.sel}`)
                await t.within(peer, async () => (await countOf(peer, c.sel)) > mid.peer, 5000, `the peer draws ${c.sel}`)
            }
            dump(t, `live-${c.id}`, { u1, u2, before, one, mid, two })
        },
    })
}

// Found while making the suite fast (m8): a URL typed live with a change
// made in its middle (a person's pause there, or a long URL outlasting
// `maxWait`) keeps its autolink to the part typed before the change:
// `<https://exa>mple.org/…`, on the maker's side too, so no card or player
// is drawn for it. (A shortened `maxWait` once made every typed URL split;
// the fast timing no longer shortens it.) Shown with the editor's own
// timing: the pause is the flush, waited for (the session has no edit
// pending), not slept. An editor bug: `open` until fixed (SESSION.md).
scenarios.push({
    name: 'accept-c-live-url-paused',
    tags: ['accept', 'matrix', 'live'],
    timing: 'real',
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        const u = uid()
        t.step('the peer types a URL, pausing in its middle')
        await newBlockAfterList(peer)
        await type(peer, 'https://exa')
        await waitFor(peer, async () => (await stateOf(peer)).live.pending === 0, 5000, 'the pause: what was typed is a change')
        await type(peer, `mple.org/${u}`)
        await press(peer, 'Enter')
        await arrived(t, host, peer)
        await t.shots('typed')
        for (const [side, page] of [['peer', peer], ['host', host]]) {
            const line = (await tailOf(page)).split('\n').find((l) => l.includes(u)) ?? ''
            t.expect(/^<?https:\/\/example\.org\/\w+>?$/.test(line), `${side}: the URL one link, whole (${JSON.stringify(line)})`)
        }
    },
})

// Item 2: the suggestion controls, by mouse and keys (pass 1).
for (const [width, theme] of [[1400, 'light'], [1000, 'dark']]) {
    scenarios.push({
        name: `accept-controls-${theme}-${width}`,
        tags: ['accept', 'a2'],
        async run(t) {
            const { host, peer } = await sharedPair(t, 'comment')
            await viewOf(host, peer, width, theme)
            const item2 = (page) => page.locator('.ezco-mde-body ol > li').nth(1).locator('p').first()
            /** From item 2's end, End, ↓: the focus there. */
            const downFromItem2 = async () => {
                await clickEnd(host, item2(host))
                await host.keyboard.press('End')
                await drawn(host)
                await host.keyboard.press('ArrowDown')
                await drawn(host)
                return focusOf(host)
            }
            t.step('peer suggests words at the end of item 2')
            await clickEnd(peer, item2(peer))
            await typeKeys(peer, ' plus a suggested tail')
            await arrived(t, host, peer)
            await t.within(host, async () => (await suggestionBarsOf(host)).length === 1, 5000, 'one set of controls')
            await clip(t, host, 'one-suggestion')
            const geo = await host.evaluate(() => {
                const c = document.querySelector('.ezco-mde-suggestion-controls')
                const r = c?.getBoundingClientRect()
                const body = document.querySelector('.ezco-mde-body').getBoundingClientRect()
                return { r: r && { x: r.x, y: r.y, w: r.width, h: r.height }, bodyRight: body.right }
            })
            t.log('geometry', JSON.stringify(geo))
            t.expect(geo.r && geo.r.x + geo.r.w <= geo.bodyRight + 40, 'the controls stay within the note')

            t.step('host reaches ✓ by ↓ from the paragraph end')
            const f1 = await downFromItem2()
            t.log('focus after ↓', f1)
            await clip(t, host, 'down')
            t.expect(/is-accept/.test(f1), `↓ from the paragraph's end reaches ✓ (got ${f1})`)
            await host.keyboard.press('ArrowRight')
            const f2 = await focusOf(host)
            t.expect(/is-reject/.test(f2), `→ moves to × (got ${f2})`)
            await host.keyboard.press('ArrowLeft')
            const f3 = await focusOf(host)
            t.expect(/is-accept/.test(f3), `← moves back to ✓ (got ${f3})`)
            await host.keyboard.press('Escape')
            await drawn(host)
            const f4 = await focusOf(host)
            t.expect(/ProseMirror/.test(f4), `Esc goes back to the note (got ${f4})`)

            t.step('host accepts by keyboard (↓, Enter)')
            await downFromItem2()
            await host.keyboard.press('Enter')
            await t.within(host, async () => (await suggestionBarsOf(host)).length === 0, 5000, 'accepted: no controls')
            await arrived(t, host, peer)
            await t.shots('accepted-by-key')
            t.expect((await textOf(host)).includes('plus a suggested tail'), 'accepted: the text stays')
            await t.within(peer, async () => (await pendingOf(peer)) === 0, 5000, 'the peer sees it accepted (no pending marks)')

            t.step('two suggestions on one line')
            await clickEnd(peer, peer.locator('.ezco-mde-body ol > li').nth(0).locator('p').first())
            await typeKeys(peer, ' first-tail')
            // Its own change before the second (a person's pause).
            await arrived(t, host, peer)
            // Into the middle of the same paragraph: after "Share it".
            const strong = peer.locator('.ezco-mde-body ol > li').nth(0).locator('strong').first()
            const sb = await strong.boundingBox()
            await peer.mouse.click(sb.x + sb.width - 1, sb.y + sb.height / 2)
            await selectionRead(peer)
            await typeKeys(peer, ' second-mid')
            await arrived(t, host, peer)
            const two = await t.within(host, async () => { const b = await suggestionBarsOf(host); return b.length === 2 && b }, 5000, 'two suggestions, two sets of controls')
            t.log('bars', JSON.stringify(two))
            await clip(t, host, 'two-on-one-line')
            t.step('host rejects the first by mouse, accepts the other')
            await host.locator('.ezco-mde-suggestion-controls .is-reject').first().click()
            await t.within(host, async () => (await suggestionBarsOf(host)).length === 1, 5000, 'one rejected')
            await idle(host)
            await host.locator('.ezco-mde-suggestion-controls .is-accept').first().click({ timeout: 5000 }).catch(() => t.expect(false, 'a second ✓ to press'))
            await t.within(host, async () => (await suggestionBarsOf(host)).length === 0, 5000, 'the other accepted')
            await arrived(t, host, peer)
            const after = await textOf(host)
            t.expect((after.includes('second-mid') ? 1 : 0) + (after.includes('first-tail') ? 1 : 0) === 1, 'one kept, one rejected')
            await t.within(peer, async () => (await pendingOf(peer)) === 0, 5000, 'the peer has nothing pending')

            t.step('a chained suggestion: a replacement, then more typed onto it')
            const item3 = (page) => page.locator('.ezco-mde-body ol > li').nth(2).locator('p').first()
            await clickEnd(peer, item3(peer))
            for (let i = 0; i < 5; i++) await peer.keyboard.press('Shift+ArrowLeft')
            await typeKeys(peer, 'words')
            // The replacement its own change, then more onto it.
            await arrived(t, host, peer)
            await typeKeys(peer, ' and then more')
            await arrived(t, host, peer)
            await clip(t, host, 'chained')
            const chained = await suggestionBarsOf(host)
            t.expect(chained.length >= 1, 'controls shown for the chained suggestion')
            await host.locator('.ezco-mde-suggestion-controls .is-accept').first().click()
            await t.within(host, async () => (await suggestionBarsOf(host)).length === 0, 5000, 'no controls left after accepting the chain')
            await arrived(t, host, peer)
            const fin = await markdownOf(host)
            t.expect(/words and then more/.test(fin) && !/text\.words/.test(fin), 'the replacement accepted whole')
            dump(t, `controls-${theme}-${width}`, { geo, f1, f2, f3, f4, two, chained, fin: fin.slice(-500), peerFin: (await markdownOf(peer)).slice(-500) })
        },
    })
}

// Item 2: where the pill stands (pass 2): a callout, a table, a URL then
// Enter, a row added to the host's table.
const PLACES = [
    { id: 'callout', make: (p, u) => components.find((c) => c.id === 'callout').make(p, u) },
    { id: 'table', make: (p, u) => components.find((c) => c.id === 'table').make(p, u) },
    { id: 'url-enter', make: async (p, u) => { await type(p, `https://example.org/${u}`); await press(p, 'Enter') } },
]

for (const [width, theme] of [[1400, 'dark'], [1000, 'light']]) {
    scenarios.push({
        name: `accept-pill-${theme}-${width}`,
        tags: ['accept', 'a2-pill'],
        async run(t) {
            const { host, peer } = await sharedPair(t, 'comment')
            await viewOf(host, peer, width, theme)
            const record = {}
            for (const place of PLACES) {
                const u = uid()
                t.step(`peer suggests ${place.id}`)
                await newBlockAfterList(peer)
                await place.make(peer, u)
                await arrived(t, host, peer)
                await clip(t, host, `${place.id}-pill`, { above: 260, below: 120 })
                record[place.id] = await t.within(host, async () => { const g = await controlsGeometry(host); return g.length >= 1 && g }, 5000, `${place.id}: the host has ✓/×`)
                t.log(place.id, JSON.stringify(record[place.id]))
                t.step(`host accepts ${place.id}`)
                await pressAll(t, host, peer, 'accept')
                await arrived(t, host, peer)
            }
            t.step('a row added to a table the host made')
            // The host's table is live (the host's own edits are); the
            // peer's new row is a suggestion.
            const u = uid()
            await newBlockAfterList(host)
            await PLACES[1].make(host, `Host${u}`)
            await arrived(t, host, peer)
            const lastCell = peer.locator('.ezco-mde-body table').filter({ hasText: `Cell Host${u}` }).first().locator('tr').last().locator('td, th').last()
            await lastCell.click()
            await selectionRead(peer)
            await peer.keyboard.press('End')
            await peer.keyboard.press('Tab')
            await drawn(peer)
            await typeKeys(peer, `Row ${u}`)
            await arrived(t, host, peer)
            await clip(t, host, 'row-pill', { above: 260, below: 120 })
            record.row = await t.within(host, async () => { const g = await controlsGeometry(host); return g.length >= 1 && g }, 5000, 'row: the host has ✓/×')
            await pressAll(t, host, peer, 'accept')
            await arrived(t, host, peer)
            const fin = { host: await tailOf(host), peer: await tailOf(peer) }
            t.eq(norm(fin.peer), norm(fin.host), 'after all accepted: the same Markdown')
            record.fin = fin
            dump(t, `pill-${theme}-${width}`, record)
        },
    })
}

// Item 2: a replacement by Shift+← accepted (pass 1).
scenarios.push({
    name: 'accept-replace-1400',
    tags: ['accept', 'replace'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'comment')
        const item3 = (page) => page.locator('.ezco-mde-body ol > li').nth(2).locator('p').first()
        t.step('peer selects the last word of item 3 by Shift+← and types over it')
        await clickEnd(peer, item3(peer))
        for (let i = 0; i < 5; i++) await peer.keyboard.press('Shift+ArrowLeft')
        const sel = await peer.evaluate(() => { const s = window.editor.state.selection; return window.editor.state.doc.textBetween(s.from, s.to) })
        t.log('peer selected', JSON.stringify(sel))
        await typeKeys(peer, 'words')
        await arrived(t, host, peer)
        await clip(t, host, 'replaced')
        t.step('host accepts')
        await host.locator('.ezco-mde-suggestion-controls .is-accept').first().click()
        await t.within(host, async () => (await suggestionBarsOf(host)).length === 0, 5000, 'accepted')
        await arrived(t, host, peer)
        const h = await markdownOf(host), p = await markdownOf(peer)
        t.expect(/tints each writer's words$/.test(h.trim()), 'the host holds the replacement at the end of item 3, nothing more')
        t.eq(norm(p), norm(h), 'both sides the same')
        dump(t, 'replace-1400', { sel, h: h.slice(-300), p: p.slice(-300) })
    },
})

// Item 2 where suggested words wrap (pass 2): the controls by keys and
// mouse, then key by key from several places, then one clean try each.
const LONG_TAIL = ' plus a suggested tail that is long enough to wrap onto the next line here'
const item2Of = (page) => page.locator('.ezco-mde-body ol > li').nth(1).locator('p').first()

/** The peer suggests the long tail at item 2's end; until it is drawn. */
async function wrappedSuggestion(t, host, peer, tail = LONG_TAIL) {
    await clickEnd(peer, item2Of(peer))
    await typeKeys(peer, tail)
    await arrived(t, host, peer)
    await t.within(host, async () => (await suggestionBarsOf(host)).length >= 1, 5000, 'the wrapped suggestion’s controls')
}

/** Keys pressed one at a time from where `start` put the caret, until ✓
 *  holds the focus; the keys and the focus after each. */
async function keysToAccept(host, keys) {
    const out = []
    for (const key of keys) {
        await host.keyboard.press(key)
        await drawn(host)
        const f = await focusOf(host)
        out.push(`${key}→${f.split(' ')[0]}`)
        if (/is-accept/.test(f)) return { reached: true, out }
    }
    return { reached: false, out }
}

for (const width of [1400, 1000]) {
    scenarios.push({
        name: `accept-controls-wrap-${width}`,
        tags: ['accept', 'a2-wrap'],
        async run(t) {
            const { host, peer } = await sharedPair(t, 'comment')
            await viewOf(host, peer, width, 'light')
            t.step('peer suggests a long tail at the end of item 2 (it wraps)')
            await wrappedSuggestion(t, host, peer)
            await clip(t, host, 'wrapped')
            t.log('geo', JSON.stringify(await controlsGeometry(host)))
            t.step('host: click the start of item 2, then keys toward ✓')
            // The start of the item's first line (not its wrapped end).
            const box = await item2Of(host).boundingBox()
            await host.mouse.click(box.x + 3, box.y + 8)
            await selectionRead(host)
            const { reached, out: keys } = await keysToAccept(host, ['End', 'ArrowDown', 'End', 'ArrowDown', 'ArrowDown'])
            t.expect(reached, `the host reaches ✓ by keys from the item's start (${keys.join(', ')})`)
            if (reached) {
                await host.keyboard.press('ArrowRight')
                const right = await focusOf(host)
                t.expect(/is-reject/.test(right), `→ reaches × (${right})`)
                await host.keyboard.press('ArrowLeft')
                await host.keyboard.press('Escape')
                await drawn(host)
                t.expect(/ProseMirror/.test(await focusOf(host)), 'Esc returns to the note')
            }
            t.step('host: × by mouse at its drawn place')
            const rej = await host.locator('.ezco-mde-suggestion-controls .is-reject').first().boundingBox()
            await host.mouse.click(rej.x + rej.width / 2, rej.y + rej.height / 2)
            await t.within(host, async () => !(await textOf(host)).includes('long enough to wrap'), 5000, 'rejected: the tail is gone on the host')
            await t.within(peer, async () => !(await textOf(peer)).includes('long enough to wrap'), 5000, 'rejected: gone on the peer')
            t.step('peer suggests again; host ✓ by keys')
            await wrappedSuggestion(t, host, peer, ' a second tail, long enough again to wrap onto the following line too')
            const box2 = await item2Of(host).boundingBox()
            await host.mouse.click(box2.x + 3, box2.y + 8)
            await selectionRead(host)
            const second = await keysToAccept(host, ['End', 'ArrowDown', 'End', 'ArrowDown', 'ArrowDown'])
            if (second.reached) await host.keyboard.press('Enter')
            await t.within(host, async () => second.reached && (await textOf(host)).includes('a second tail') && (await suggestionBarsOf(host)).length === 0, 5000, `accepted by Enter on ✓ (${second.out.join(', ')})`)
            await t.within(peer, async () => (await pendingOf(peer)) === 0, 5000, 'accepted: nothing pending on the peer')
            dump(t, `wrap-${width}`, { keys, keys2: second.out })
        },
    })
}

/** The caret against item 2's paragraph: its position, the paragraph's
 *  end, and the focus. */
const caretVsItem2 = (page) =>
    page.evaluate(() => {
        const sel = window.editor.state.selection
        let end = null
        window.editor.state.doc.descendants((node, pos) => {
            if (end === null && node.type.name === 'paragraph' && node.textContent.startsWith('Open the link')) end = pos + 1 + node.content.size
        })
        const a = document.activeElement
        return { head: sel.head, paraEnd: end, focus: a?.classList.contains('is-accept') ? '✓' : a?.classList.contains('is-reject') ? '×' : a?.tagName.toLowerCase() }
    })

for (const width of [1400, 1000]) {
    scenarios.push({
        name: `accept-wrap-probe-${width}`,
        tags: ['accept', 'a2-wrap-probe'],
        async run(t) {
            const { host, peer } = await sharedPair(t, 'comment')
            await viewOf(host, peer, width, 'light')
            await wrappedSuggestion(t, host, peer)
            const trail = []
            const tryKeys = async (label, start, keys) => {
                await start()
                await selectionRead(host)
                const row = { label, start: await caretVsItem2(host), keys: [] }
                for (const key of keys) {
                    await host.keyboard.press(key)
                    await drawn(host)
                    const c = await caretVsItem2(host)
                    row.keys.push(`${key}→${c.focus === '✓' || c.focus === '×' ? c.focus : c.head - c.paraEnd}`)
                    if (c.focus === '✓') break
                }
                await clip(t, host, label)
                if (/✓/.test(row.keys.join())) {
                    await host.keyboard.press('Escape')
                    await drawn(host)
                }
                trail.push(row)
                t.log(label, JSON.stringify(row))
            }
            const box = async () => item2Of(host).boundingBox()
            const controls = async () => host.locator('.ezco-mde-suggestion-controls').first().boundingBox()
            // The item's first line, then End and ↓ one at a time.
            await tryKeys('start-then-down', async () => { const b = await box(); await host.mouse.click(b.x + 3, b.y + 8) }, ['End', 'ArrowDown', 'ArrowDown', 'ArrowDown'])
            // A click just left of ✓ (after the suggested text's last word), then ↓; End first.
            await tryKeys('beside-check', async () => { const c = await controls(); await host.mouse.click(c.x - 4, c.y + c.height / 2) }, ['ArrowDown'])
            await tryKeys('beside-check-end', async () => { const c = await controls(); await host.mouse.click(c.x - 4, c.y + c.height / 2) }, ['End', 'ArrowDown'])
            // From item 3's start, ↑.
            await tryKeys('from-item3-up', async () => { const b = await host.locator('.ezco-mde-body ol > li').nth(2).locator('p').first().boundingBox(); await host.mouse.click(b.x + 3, b.y + 8) }, ['Home', 'ArrowUp', 'ArrowUp'])
            // The middle of the last line (the suggested words), End, ↓; ↓ alone.
            // (A press on the drawn words puts the caret at their insertion
            // point, the paragraph's end.)
            await tryKeys('last-line-mid-end', async () => { const c = await controls(); await host.mouse.click(c.x - 200, c.y + c.height / 2) }, ['End', 'ArrowDown', 'ArrowDown'])
            await tryKeys('last-line-mid-down', async () => { const c = await controls(); await host.mouse.click(c.x - 30, c.y + c.height / 2) }, ['ArrowDown'])
            // Tab from beside ✓ (the list's indent: not expected to reach it).
            await tryKeys('beside-check-tab', async () => { const c = await controls(); await host.mouse.click(c.x - 4, c.y + c.height / 2) }, ['Tab'])
            t.expect(trail.filter((r) => !/tab/.test(r.label)).every((r) => r.keys.some((k) => k.includes('✓'))), 'every way (but Tab, the list\'s indent) reaches ✓')
            dump(t, `wrap-probe-${width}`, trail)
        },
    })
}

// The suggested words on the host are drawn, not the note's own text: a
// click on them places no caret. So the person clicks the item's own last
// words ("paste, Enter."), just before the suggestion.
const ownLastWords = (page) =>
    page.evaluate(() => {
        const p = document.querySelectorAll('.ezco-mde-body ol > li')[1].querySelector('p')
        const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT)
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
            const i = n.textContent.indexOf('paste')
            if (i < 0) continue
            const range = document.createRange()
            range.setStart(n, i + 1)
            range.setEnd(n, i + 2)
            const r = range.getBoundingClientRect()
            return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
        }
        return null
    })

for (const width of [1400, 1000]) {
    for (const [label, keys] of [['own-end-down', ['End', 'ArrowDown']], ['own-down', ['ArrowDown']], ['own-right-down', [...Array(12).fill('ArrowRight'), 'ArrowDown']]]) {
        scenarios.push({
            name: `accept-wrap-one-${label}-${width}`,
            tags: ['accept', 'a2-wrap-one'],
            async run(t) {
                const { host, peer } = await sharedPair(t, 'comment')
                await viewOf(host, peer, width, 'light')
                await wrappedSuggestion(t, host, peer)
                // The note at rest before the point is read (a redraw under
                // load moved the words after it was taken).
                await Promise.all([idle(host), idle(peer)])
                await frames(host)
                const at = await ownLastWords(host)
                await host.mouse.click(at.x, at.y)
                await selectionRead(host)
                const start = await caretVsItem2(host)
                const out = []
                for (const key of keys) {
                    await host.keyboard.press(key)
                    await drawn(host)
                    const c = await caretVsItem2(host)
                    out.push(`${key}→${c.focus === '✓' || c.focus === '×' ? c.focus : c.head - c.paraEnd}`)
                }
                await clip(t, host, 'after-keys')
                t.expect(out[out.length - 1].endsWith('✓'), `${keys.join(', ')} from the item's own last words reaches ✓ (${out.join(', ')}; start ${start.head - start.paraEnd})`)
                dump(t, `wrap-one-${label}-${width}`, { start: start.head - start.paraEnd, out })
            },
        })
    }
}

// The front matter (pass 2): a suggested property seen, ✓ by keys, accepted.
scenarios.push({
    name: 'accept-frontmatter',
    tags: ['accept', 'a2-fm'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'comment')
        const u = uid()
        t.step('peer suggests a property')
        t.expect(await intoFrontMatter(peer), 'the peer reaches the front matter by ↑')
        await peer.keyboard.press('End')
        await peer.keyboard.press('Enter')
        await typeKeys(peer, `tags: shared-${u}`)
        await drawn(peer)
        await peer.keyboard.press('Escape')
        await arrived(t, host, peer)
        await t.within(host, async () => (await controlsGeometry(host)).length >= 1, 5000, 'the host has ✓/× for the property')
        await t.shots('suggested')
        const seen = await host.evaluate((u) => {
            const all = [...document.querySelectorAll('.ezco-mde-body *')].filter((e) => e.childElementCount === 0 && (e.textContent ?? '').includes(u))
            return all.map((e) => {
                const r = e.getBoundingClientRect()
                const hit = r.height > 0 ? document.elementFromPoint(r.x + Math.min(5, r.width / 2), r.y + r.height / 2) : null
                return { tag: `${e.tagName.toLowerCase()}.${[...e.classList].join('.')}`, h: Math.round(r.height), y: Math.round(r.y), onTop: !!hit && (hit === e || e.contains(hit) || hit.contains(e)) }
            })
        }, u)
        t.log('where the property is drawn', JSON.stringify(seen))
        t.expect(seen.some((s) => s.h > 0 && s.onTop), 'the host sees the suggested property (drawn, on top)')
        const geo = await controlsGeometry(host)
        t.expect(geo.length >= 1 && geo[0].hit === 'the controls', `the host's ✓ is on top where it is drawn (hit ${geo[0]?.hit})`)
        await clip(t, host, 'suggested', { above: 200, below: 160 })

        t.step('host reaches ✓ by keyboard')
        // A person: click the title, Home, ↑ toward the properties, then
        // ↓/Tab toward ✓; each key's focus is logged.
        await clickEnd(host, host.locator('.ezco-mde-body h1').first())
        await host.keyboard.press('Home')
        const { reached, out: keys } = await keysToAccept(host, ['ArrowUp', 'ArrowUp', 'End', 'ArrowDown', 'ArrowDown', 'Tab'])
        t.expect(reached, `the host reaches ✓ by the keyboard (${keys.join(', ')})`)
        if (reached) await host.keyboard.press('Enter')
        await t.within(host, async () => (await suggestionBarsOf(host)).length === 0, 5000, 'no controls left on the host')
        await arrived(t, host, peer)
        const md = { host: (await markdownOf(host)).slice(0, 200), peer: (await markdownOf(peer)).slice(0, 200) }
        t.expect(md.host.includes(`tags: shared-${u}`), 'accepted: the host\'s front matter holds the property')
        t.eq(norm(md.peer), norm(md.host), 'accepted: the same front matter on both sides')
        t.expect((await pendingOf(peer)) === 0, 'accepted: nothing pending on the peer')
        dump(t, 'frontmatter', { u, seen, geo, keys, reached, md })
    },
})

// Enter inside one's own suggestion, then a word: a new item (pass 2;
// covers pass 1's two items after item 3).
for (const variant of ['end', 'middle']) {
    scenarios.push({
        name: `accept-enter-in-suggestion-${variant}`,
        tags: ['accept', 'a2-enter'],
        async run(t) {
            const { host, peer } = await sharedPair(t, 'comment')
            const u = uid()
            t.step('peer adds item 4 after item 3')
            await endOfItem3(peer)
            await peer.keyboard.press('Enter')
            await typeKeys(peer, `Fourth item here ${u}`)
            await arrived(t, host, peer)
            t.step(`peer presses Enter at the ${variant} of its own suggestion and types a word`)
            // Back over " here <u>" to stand after "Fourth item".
            if (variant === 'middle') for (let i = 0; i < ` here ${u}`.length; i++) await peer.keyboard.press('ArrowLeft')
            await drawn(peer)
            await peer.keyboard.press('Enter')
            await typeKeys(peer, `Fifth${u}`)
            await arrived(t, host, peer)
            await clip(t, host, 'enter-word', { above: 220, below: 120 })
            const items = (page) => page.evaluate(() => [...document.querySelectorAll('.ezco-mde-body ol > li')].map((li) => ({ text: li.innerText.replace(/[✓×]/g, '').trim().slice(0, 60), strong: [...li.querySelectorAll('strong')].map((s) => s.textContent) })))
            const sug = { host: await items(host), peer: await items(peer), bars: await suggestionBarsOf(host) }
            t.log('suggested', JSON.stringify(sug))
            t.eq(sug.host.length, 5, 'the host draws five items')
            t.eq(sug.peer.length, 5, 'the peer draws five items')
            const fifthOnHost = sug.host.find((i) => i.text.includes(`Fifth${u}`))
            t.expect(fifthOnHost && fifthOnHost.text.startsWith(`Fifth${u}`) && !fifthOnHost.strong.some((s) => s.includes('Fifth')), `the host draws "Fifth${u}" as an item of its own, not bold (${JSON.stringify(fifthOnHost)})`)
            t.step('host accepts')
            await pressAll(t, host, peer, 'accept')
            await arrived(t, host, peer)
            const acc = { host: await tailOf(host), peer: await tailOf(peer), hostItems: await items(host), peerItems: await items(peer) }
            t.eq(norm(acc.peer), norm(acc.host), 'accepted: the same Markdown on both sides')
            const md = await markdownOf(host)
            const expected = variant === 'end' ? [`4. Fourth item here ${u}`, `5. Fifth${u}`] : ['4. Fourth item', `5. Fifth${u} here ${u}`]
            t.expect(expected.every((line) => md.includes(line)), `accepted: the list ends ${JSON.stringify(expected)}`)
            t.eq(acc.hostItems.length, 5, 'accepted: five items on the host')
            t.eq(acc.peerItems.length, 5, 'accepted: five items on the peer')
            dump(t, `enter-${variant}`, { u, sug, acc, mdTail: md.slice(-300) })
        },
    })
}

// Fences pasted on both sides (pass 2's six; pass 1's caret-in-heading and
// no-peer-fence; the + tab).

/** On `page`: a paragraph after the fence at the note's end (click at the
 *  end of the fence's code, then ↓ twice, out below it). */
async function belowLastFence(page) {
    await page.locator('.ezco-mde-body .cm-content').last().click()
    await frames(page)
    await page.keyboard.press('Control+End')
    await page.keyboard.press('ArrowDown')
    await drawn(page)
    await page.keyboard.press('ArrowDown')
    await drawn(page)
}

for (const [first, second] of [['peer', 'host'], ['host', 'peer']]) {
    for (const where of ['before', 'after', 'before-same']) {
        scenarios.push({
            name: `accept-fences-${first}-first-${where}`,
            tags: ['accept', where === 'before-same' ? 'a2-fences-same' : 'a2-fences'],
            async run(t) {
                const { host, peer } = await sharedPair(t, 'edit')
                const sides = { host, peer }
                const a = sides[first], b = sides[second]
                const ua = uid(), ub = uid()
                t.step(`${first} pastes a ts fence after the list`)
                await newBlockAfterList(a)
                await pasteIntoNote(a, '```ts\nconst from_' + first + '_' + ua + ' = 1\n```')
                await arrived(t, a, b)
                t.step(`${second} pastes a fence ${where} it`)
                if (where !== 'after') await newBlockAfterList(b)
                else await belowLastFence(b)
                t.log(`${second} caret`, JSON.stringify(await caretWhere(b)))
                // The first pass's case: the same language (ts) both sides.
                if (where === 'before-same') await pasteIntoNote(b, '```ts\nconst from_' + second + '_' + ub + ' = 2\n```')
                else await pasteIntoNote(b, '```py\nprint("from_' + second + '_' + ub + '")\n```')
                await arrived(t, a, b, 20_000)
                await t.shots('second-pasted')
                const md = { host: await markdownOf(host), peer: await markdownOf(peer) }
                const tails = { host: await tailOf(host), peer: await tailOf(peer) }
                t.log('tails', JSON.stringify(tails))
                t.eq(norm(md.peer), norm(md.host), 'settled, both sides hold the same Markdown')
                for (const side of ['host', 'peer']) {
                    t.expect(tails[side].includes(`from_${first}_${ua} = 1`) && tails[side].includes(`from_${second}_${ub}`), `${side} holds both fences whole`)
                    t.expect((tails[side].match(/```/g) ?? []).length === 4, `${side} holds two fences, no more (got ${(tails[side].match(/```/g) ?? []).length / 2})`)
                }
                t.step(`${first} types into its fence after the merge`)
                // The two fences are tabs of one group: its own (ts) tab first.
                // (Only where the two are tabs: fences apart have no such tab,
                // so a tab not there is not waited for.)
                const tab = a.locator('.ezco-mde-body').getByText('ts', { exact: true }).first()
                if (await tab.isVisible().catch(() => false)) await tab.click({ timeout: 3000 }).catch(() => {})
                await frames(a)
                await a.locator('.ezco-mde-body .cm-content').filter({ hasText: `from_${first}_${ua}` }).first().click({ timeout: 5000 }).catch(() => t.expect(false, `${first} finds its fence to click`))
                await a.keyboard.press('End')
                await typeKeys(a, ' // more')
                await arrived(t, a, b)
                const md2 = { host: await markdownOf(host), peer: await markdownOf(peer) }
                t.eq(norm(md2.peer), norm(md2.host), 'after typing on: both sides the same')
                t.expect(md2.host.includes(`from_${first}_${ua} = 1 // more`), 'the typing landed in the fence on the host')
                dump(t, `fences-${first}-first-${where}`, { tails, tails2: { host: await tailOf(host), peer: await tailOf(peer) } })
            },
        })
    }
}

for (const [variant, peerCaretAway] of [['caret-in-heading', true], ['no-peer-fence', null]]) {
    scenarios.push({
        name: `accept-fence-split-${variant}`,
        tags: ['accept', 'split'],
        async run(t) {
            const { host, peer } = await sharedPair(t, 'edit')
            if (peerCaretAway !== null) {
                t.step('peer pastes a ts fence after the list, its caret then in the heading')
                await newBlockAfterList(peer)
                await pasteIntoNote(peer, '```ts\nconst fromPeer = 1\n```')
                await arrived(t, host, peer)
                await clickEnd(peer, peer.locator('.ezco-mde-body h1').first())
            }
            t.step('host pastes a ts fence after the list')
            await newBlockAfterList(host)
            await pasteIntoNote(host, '```ts\nconst fromHost = 2\n```')
            await arrived(t, host, peer, 20_000)
            await t.shots('host-pasted')
            const at = { host: await tailOf(host), peer: await tailOf(peer) }
            t.log('settled', JSON.stringify(at))
            t.eq(norm(at.peer), norm(at.host), 'settled, both sides hold the same Markdown')
            dump(t, `split-${variant}`, at)
        },
    })
}

scenarios.push({
    name: 'accept-fence-plus-tab',
    tags: ['accept', 'split'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        t.step('host pastes a ts fence after the list')
        await newBlockAfterList(host)
        await pasteIntoNote(host, '```ts\nconst fromHost = 2\n```')
        await arrived(t, host, peer)
        t.step('peer presses + on the fence group, Escape from the field, types code')
        await peer.locator('.ezco-mde-body').getByText('+', { exact: true }).last().click()
        await waitFor(peer, () => peer.evaluate(() => !!document.activeElement?.classList.contains('cm-toolbar-input')), 3000, 'the new tab’s field').catch((e) => t.log(e.message))
        await t.shot(peer, 'plus')
        await peer.keyboard.press('Escape')
        await drawn(peer)
        await peer.locator('.ezco-mde-body .cm-content').last().click()
        await typeKeys(peer, 'let second = 3')
        await arrived(t, host, peer)
        await t.shots('typed')
        const at = { host: await tailOf(host), peer: await tailOf(peer) }
        t.log('at', JSON.stringify(at))
        t.eq(norm(at.host), norm(at.peer), 'both sides hold the same Markdown')
        t.expect(at.host.includes('let second = 3'), 'the host holds the peer\'s second tab')
        dump(t, 'plus-tab', at)
    },
})

// File-named fences suggested (pass 1).
scenarios.push({
    name: 'accept-file-suggested',
    tags: ['accept', 'a5'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'comment')
        t.step('peer makes a file-named fence')
        await newBlockAfterList(peer)
        const name = `proposed-${uid()}.ts`
        await fileFence(t, peer, name, 'export const proposed = 42')
        await arrived(t, host, peer)
        await t.within(host, async () => (await suggestionBarsOf(host)).length >= 1, 5000, 'the host shows ✓/× for the fence')
        await t.shots('suggested')
        dump(t, 'file-suggested', { name, hostMd: await markdownOf(host), peerMd: await markdownOf(peer), hostOutline: await outlineOf(host), peerOutline: await outlineOf(peer), bars: await suggestionBarsOf(host) })
        t.step('host accepts')
        await pressAll(t, host, peer, 'accept')
        await arrived(t, host, peer)
        const rows = await paletteRows(host, name)
        await host.keyboard.press('Escape')
        t.expect(rows.some((r) => r.includes(name) && !/^Create/.test(r)), `accepted, the host's vault offers ${name} (rows ${JSON.stringify(rows.slice(0, 5))})`)
        dump(t, 'file-accepted', { name, rows, hostMd: await markdownOf(host), peerMd: await markdownOf(peer), hostOutline: await outlineOf(host) })
    },
})

for (const [existing, choice, how] of [
    ['src/App.tsx', 0, 'keep'],
    ['src/App.tsx', 1, 'theirs'],
    ['example.ts', 1, 'theirs'],
    ['README.md', 0, 'keep'],
]) {
    scenarios.push({
        name: `accept-file-exists-${existing.replace(/\W+/g, '_')}-${how}`,
        tags: ['accept', 'a5', 'exists'],
        async run(t) {
            const { host, peer } = await sharedPair(t, 'comment')
            const marker = `overwritten_${uid()}`
            t.step(`peer makes a fence named ${existing}`)
            await newBlockAfterList(peer)
            await fileFence(t, peer, existing, `export const ${marker} = true`)
            await arrived(t, host, peer)
            const tag = await t.within(host, () => host.evaluate(() => document.querySelector('.ezco-mde-suggestion-fence-tag')?.textContent ?? null), 5000, 'the host’s card for the fence')
            t.expect(/exists/.test(tag ?? ''), `the host's card says the name exists (got ${tag})`)
            t.step('host accepts')
            await host.locator('.ezco-mde-suggestion-controls .is-accept').first().click()
            const menuOpen = () => host.evaluate(() => [...document.querySelectorAll('.ezco-mde-suggestion-file-menu')].filter((e) => e.getBoundingClientRect().height > 0).map((e) => e.innerText))
            const menu = (await t.within(host, async () => { const m = await menuOpen(); return m.length && m }, 5000, 'the host is asked which to keep')) ?? []
            t.log('menu', JSON.stringify(menu))
            t.expect(menu.length === 1, 'one question of which to keep')
            for (let i = 0; i < choice; i++) await host.keyboard.press('ArrowDown')
            await host.keyboard.press('Enter')
            await waitFor(host, async () => !(await menuOpen()).length, 5000, 'the question answered').catch((e) => t.log(e.message))
            await arrived(t, host, peer)
            await t.shots(`chosen-${how}`)
            const after = { hostMd: (await markdownOf(host)).slice(-300), peerMd: (await markdownOf(peer)).slice(-300), hostOutline: (await outlineOf(host)).slice(-800) }
            const original = await openAndRead(t, host, existing, 'original')
            t.expect(!JSON.stringify(original.shown).includes(marker), `${existing} in the host's vault does not hold the peer's text`)
            let conflict = null
            if (how === 'theirs') {
                // The copy the fence names, read from the note as it was
                // before the original was opened.
                const stem = existing.replace(/\.[^.]+$/, '')
                const named = new RegExp('```(' + stem.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&') + ' \\(conflict [^)]+\\)[^\\n]*)').exec(after.hostMd)?.[1]
                t.log('the fence names', named)
                conflict = await openAndRead(t, host, named ?? `${stem.split('/').pop()} (conflict`, 'conflict')
                t.expect(JSON.stringify(conflict.shown).includes(marker), 'the conflict copy holds the peer\'s text')
            }
            dump(t, `exists-${existing.replace(/\W+/g, '_')}-${how}`, { menu, tag, after, original, conflict, marker })
        },
    })
}

// A hostile Can-edit peer: fences named after hidden or outside paths
// (pass 1's targets, pass 2's checks).
for (const [label, target, told] of [
    ['settings', '.settings/global.yaml', true],
    ['escape', '../escape.md', true],
    ['app', 'src/App.tsx', false],
    ['hidden', '.vault/evil.md', false],
]) {
    scenarios.push({
        name: `accept-hostile-${label}`,
        tags: ['accept', 'hostile'],
        async run(t) {
            const { host, peer } = await sharedPair(t, 'edit')
            // Long enough not to turn up by chance in a search of every file
            // of the host's storage (signatures and version records too).
            const tag = uid() + uid() + uid()
            t.step(`peer names a fence ${target}`)
            await newBlockAfterList(peer)
            await fileFence(t, peer, target, `marker: hostile ${tag}`)
            // Idle covers the live writer of fence files (its settle pause).
            await arrived(t, host, peer)
            await t.shots('named')
            const written = (await opfsFind(host, '.')).filter((f) => f.text.includes(tag))
            t.expect(written.length === 0, `nothing holding the peer's text is written in the host's storage (found ${JSON.stringify(written.map((f) => f.path))})`)
            if (told) {
                const notice = await host.evaluate(() => {
                    const fences = [...document.querySelectorAll('.ezco-mde-body .cm-editor')]
                    const group = fences[fences.length - 1]?.closest('[class*=fence], [class*=code], pre, div')?.parentElement
                    const titled = [...(group?.querySelectorAll('[title]') ?? [])].map((e) => e.getAttribute('title')).filter(Boolean).slice(0, 10)
                    const visible = [...document.querySelectorAll('.ezco-mde-body *')].filter((e) => e.childElementCount === 0 && /not written|refus|outside|hidden|not saved|cannot|can't|won't/i.test(e.textContent ?? '') && e.getBoundingClientRect().height > 0).map((e) => `${e.className}: ${e.textContent.trim().slice(0, 120)}`)
                    const toasts = [...document.querySelectorAll('[role=status], [role=alert], [class*=toast], [class*=notice]')].filter((e) => e.getBoundingClientRect().height > 0).map((e) => e.textContent.trim().slice(0, 120))
                    return { titled, visible, toasts }
                })
                t.log('host told', JSON.stringify(notice))
                t.expect(notice.visible.length > 0 || notice.toasts.some((s) => s) || notice.titled.some((s) => /not written|refus|outside|hidden/i.test(s)), 'the host is told the file was not written')
            }
            const rows = await paletteRows(host, target.split('/').pop())
            await host.keyboard.press('Escape')
            dump(t, `hostile-${label}`, { target, tag, written, rows: rows.slice(0, 8), hostTail: await tailOf(host), peerTail: await tailOf(peer) })
        },
    })
}

// ------------------------------------------------------------------------------
// Final acceptance pass (2026-10-31): existing blocks changed by the peer
// ------------------------------------------------------------------------------
//
// The table above makes new blocks. A person also changes what is there:
// ticks a task the host wrote, deletes an item, takes back what it
// suggested with Ctrl+Z.

/** The host's own task, typed before the share, after the list. */
async function hostTask(t, host, u) {
    await newBlockAfterList(host)
    await typeKeys(host, `- [ ] Final task ${u}`)
    await idle(host)
}
const taskBox = (page, u) => page.locator('.ezco-mde-body li', { hasText: `Final task ${u}` }).locator('input[type=checkbox]').first()

for (const rights of ['edit', 'comment']) {
    scenarios.push({
        name: `final-task-ticked-${rights}`,
        tags: ['accept', 'final', 'item-5a'],
        async run(t) {
            const host = await t.host()
            const u = uid()
            t.step('the host writes a task, ticks and unticks it itself, then shares')
            await hostTask(t, host, u)
            await taskBox(host, u).click()
            await idle(host)
            t.log(`host's own tick: ${(await markdownOf(host)).split('\n').find((l) => l.includes(`Final task ${u}`))}`)
            t.expect((await markdownOf(host)).includes(`[x] Final task ${u}`), 'the host ticks its own task by a click')
            await taskBox(host, u).click()
            await idle(host)
            const { peer } = await sharedPair(t, rights)
            await t.within(peer, async () => (await taskBox(peer, u).count()) === 1, 8000, 'the peer shows the host’s task')
            t.step(`the peer ticks it (${rights})`)
            const disabled = await taskBox(peer, u).evaluate((b) => b.disabled || b.closest('[contenteditable="false"]') !== null && b.getAttribute('aria-disabled') === 'true').catch(() => null)
            t.log(`the peer's input held at the click (its live session starting): ${(await stateOf(peer)).file.loading}`)
            await taskBox(peer, u).click()
            await arrived(t, host, peer)
            const first = await taskBox(peer, u).isChecked()
            t.log(`peer's box checked after its click: ${first}`)
            if (rights === 'edit' && !first) {
                // A person clicks again when the first click shows nothing.
                await taskBox(peer, u).click()
                await arrived(t, host, peer)
                t.log(`peer's box checked after a second click: ${await taskBox(peer, u).isChecked()}`)
                t.expect(false, 'the peer’s first click on the box ticked nothing')
            }
            await t.shots('ticked')
            const hostMd = await markdownOf(host)
            const peerMd = await markdownOf(peer)
            t.log(`host: ${hostMd.split('\n').find((l) => l.includes(`Final task ${u}`))} peer: ${peerMd.split('\n').find((l) => l.includes(`Final task ${u}`))} bars ${JSON.stringify(await suggestionBarsOf(host))} disabled ${disabled}`)
            if (rights === 'edit') {
                t.expect(hostMd.includes(`[x] Final task ${u}`), 'the host’s task ticked')
                t.expect(await taskBox(host, u).isChecked(), 'the host draws it ticked')
            } else {
                // A commenter's tick: a suggestion the host can take, or a
                // box the commenter is shown it cannot tick. Never a tick the
                // host does not see while the commenter's box shows it.
                const bars = (await suggestionBarsOf(host)).length
                const peerChecked = await taskBox(peer, u).isChecked()
                t.expect(bars > 0 || !peerChecked, `the commenter’s tick is a suggestion on the host or is refused on the peer (bars ${bars}, peer box checked ${peerChecked})`)
                if (bars > 0) {
                    await pressAll(t, host, peer, 'accept')
                    await arrived(t, host, peer)
                    t.expect((await markdownOf(host)).includes(`[x] Final task ${u}`), 'accepted: the host’s task ticked')
                    t.expect((await markdownOf(peer)).includes(`[x] Final task ${u}`), 'accepted: the peer’s task ticked')
                }
            }
            await t.shots('after')
        },
    })
}

// The final-fixes stream: the peer's first click after joining on each kind
// of control the note draws, made by the host before it shares. The click
// comes as soon as the control shows, while the peer's live session starts
// (its input held): it used to act on the note the session then read in
// over it (the task's box above unticked again).
const firstClickTargets = [
    {
        id: 'fold',
        make: (p, u) => components.find((c) => c.id === 'callout-fold').make(p, u),
        target: (p) => p.locator('.ezco-mde-body .ezco-mde-callout-fold').first(),
        what: 'the folded callout opens',
        done: (p) => p.evaluate(() => { const c = document.querySelector('.ezco-mde-body .ezco-mde-callout-fold')?.closest('[data-callout]'); return !!c && !c.classList.contains('is-collapsed') }),
    },
    {
        id: 'code-field',
        make: (p, u) => components.find((c) => c.id === 'code-lang').make(p, u),
        target: (p) => p.locator('.ezco-mde-body .cm-editor[data-fence] .cm-toolbar-input').first(),
        what: 'the code block’s field takes the focus',
        done: (p) => p.evaluate(() => !!document.activeElement?.matches?.('.ezco-mde-body .cm-editor[data-fence] .cm-toolbar-input')),
    },
    {
        id: 'code',
        make: (p, u) => components.find((c) => c.id === 'code-lang').make(p, u),
        target: (p) => p.locator('.ezco-mde-body .cm-editor[data-fence] .cm-content').first(),
        what: 'the code takes the focus and the caret',
        done: (p) => p.evaluate(() => !!document.activeElement?.matches?.('.ezco-mde-body .cm-editor[data-fence] .cm-content')),
    },
    {
        id: 'link',
        make: (p, u) => components.find((c) => c.id === 'link').make(p, u),
        target: (p) => p.locator('.ezco-mde-body a[href*="example.com"]').first(),
        what: 'the link’s popover opens',
        done: async (p) => (await stateOf(p)).popover?.input?.includes('example.com') ?? false,
    },
]
for (const target of firstClickTargets) {
    scenarios.push({
        name: `final-first-click-${target.id}`,
        tags: ['accept', 'final', 'final-fixes', 'item-5a'],
        async run(t) {
            const host = await t.host()
            const u = uid()
            t.step(`the host makes a ${target.id} after the list, then shares`)
            await newBlockAfterList(host)
            await target.make(host, u)
            await idle(host)
            const { peer } = await sharedPair(t, 'edit')
            await t.within(peer, async () => (await target.target(peer).count()) === 1, 8000, `the peer shows the host’s ${target.id}`)
            t.step(`the peer clicks the ${target.id} at once`)
            t.log(`the peer's input held at the click: ${(await stateOf(peer)).file.loading}`)
            await target.target(peer).click()
            await idle(peer)
            await frames(peer)
            await t.within(peer, target.done, 5000, `the peer’s first click: ${target.what}`)
            await t.shots('clicked')
            if (target.id === 'code') {
                t.step('the peer types in the code')
                await typeKeys(peer, `x${u}`)
                await arrived(t, host, peer)
                t.expect((await markdownOf(host)).includes(`x${u}`), 'the host has what the peer typed in the code')
                t.expect(/```ts\n[^`]*x\w+/.test(await markdownOf(peer)), 'the peer’s keys went into the fence')
            }
        },
    })
}

// The final-fixes critic: the held press's edges. A person's press is not
// instant: the button may come up after the hold has ended (the press is
// pressed again then, and the real mouseup and click must not press it a
// second time). A reader's first click ticks nothing on either side.
for (const how of ['slow-press', 'read']) {
    scenarios.push({
        name: `critic-first-click-task-${how}`,
        tags: ['accept', 'final', 'final-fixes', 'item-5a', 'critic'],
        async run(t) {
            const host = await t.host()
            const u = uid()
            t.step('the host writes a task, then shares')
            await hostTask(t, host, u)
            const { peer } = await sharedPair(t, how === 'read' ? 'read' : 'edit')
            await t.within(peer, async () => (await taskBox(peer, u).count()) === 1, 8000, 'the peer shows the host’s task')
            // The box as drawn now (the note may be drawn again under it).
            const box = await waitFor(peer, () => taskBox(peer, u).boundingBox().catch(() => null), 5000, 'the box drawn')
            const heldAtDown = (await stateOf(peer)).file.loading
            t.log(`the peer's input held at the press: ${heldAtDown}`)
            if (how === 'slow-press') {
                t.step('the peer presses the box, lets go once the hold is over')
                await peer.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
                await peer.mouse.down()
                await waitFor(peer, async () => !(await stateOf(peer)).file.loading, 10_000, 'the hold over')
                await frames(peer)
                await peer.mouse.up()
            } else {
                t.step('the reader clicks the box at once')
                await taskBox(peer, u).click()
            }
            await arrived(t, host, peer)
            const line = (md) => md.split('\n').find((l) => l.includes(`Final task ${u}`))
            t.log(`held at the press ${heldAtDown}; host: ${line(await markdownOf(host))} peer: ${line(await markdownOf(peer))} peer box ${await taskBox(peer, u).isChecked()}`)
            const ticked = how === 'slow-press'
            t.eq(await taskBox(peer, u).isChecked(), ticked, `the peer’s box ${ticked ? 'ticked once (not twice)' : 'not ticked'}`)
            t.eq((await markdownOf(host)).includes(`[x] Final task ${u}`), ticked, `the host’s task ${ticked ? 'ticked' : 'not ticked'}`)
            t.eq((await markdownOf(peer)).includes(`[x] Final task ${u}`), ticked, `the peer’s note ${ticked ? 'ticked' : 'not ticked'}`)
            await t.shots('pressed')
        },
    })
}

scenarios.push({
    name: 'final-item-deleted-suggested',
    tags: ['accept', 'final', 'item-5a', 'suggest'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'comment')
        // Item 3 (short, one line): the end, Shift+Home, Backspace.
        const item = (page) => page.locator('.ezco-mde-body ol > li').nth(2).locator('p').first()
        const own = (page) => item(page).evaluate((el) => { const c = el.cloneNode(true); c.querySelectorAll('[contenteditable="false"]').forEach((w) => w.remove()); return c.textContent.trim() })
        for (const which of ['reject', 'accept']) {
            const before = await own(peer)
            const hostBefore = squashed(await textOf(host))
            t.step(`the peer selects item 3’s line and deletes it (then the host’s ${which})`)
            await clickEnd(peer, item(peer))
            await peer.keyboard.press('Shift+Home')
            await selectionRead(peer)
            const selected = await peer.evaluate(() => { const { from, to } = window.editor.state.selection; return window.editor.state.doc.textBetween(from, to) })
            t.log(`item 3: ${JSON.stringify(before)}; selected ${JSON.stringify(selected)}`)
            await peer.keyboard.press('Backspace')
            await arrived(t, host, peer)
            const gone = selected.trim()
            t.log(`peer item now ${JSON.stringify(await own(peer))}; host suggested ${JSON.stringify(await suggestedTextOf(host))}; bars ${JSON.stringify(await suggestionBarsOf(host))}`)
            await t.within(host, async () => (await suggestionBarsOf(host)).length > 0, 5000, `${which}: the host shows ✓ and × for the deletion`)
            t.expect(squashed(await suggestedTextOf(host)).includes(squashed(gone).slice(0, 30)), `${which}: the host shows the deleted words as a suggested deletion`)
            t.eq(squashed(await textOf(host)), hostBefore, `${which}: the host’s text unchanged until decided`)
            await t.shots(`deleted-${which}`)
            await pressAll(t, host, peer, which)
            await arrived(t, host, peer)
            if (which === 'reject') {
                t.expect(squashed(await textOf(host)).includes(squashed(gone)), 'rejected: the words kept on the host')
                await t.within(peer, async () => (await own(peer)) === before && (await pendingOf(peer)) === 0, 5000, 'rejected: the words back on the peer, nothing pending')
            } else {
                t.expect(!squashed(await textOf(host)).includes(squashed(gone)), 'accepted: the words gone on the host')
                await t.within(peer, async () => !squashed(await textOf(peer)).includes(squashed(gone)), 5000, 'accepted: gone on the peer')
            }
            t.eq((await suggestionBarsOf(host)).length, 0, `${which}: no controls left`)
            await t.shots(which)
        }
    },
})
const squashed = (s) => s.replace(/\s+/g, ' ').trim()

scenarios.push({
    name: 'final-suggestion-undone',
    tags: ['accept', 'final', 'item-5a', 'suggest'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'comment')
        const u = uid()
        t.step('the peer suggests a sentence after item 3')
        await endOfItem3(peer)
        await typeKeys(peer, ` undo me ${u}`)
        await arrived(t, host, peer)
        await t.within(host, async () => (await suggestedTextOf(host)).includes(u), 5000, 'the host shows the suggestion')
        await t.shots('suggested')
        t.step('the peer presses Ctrl+Z until it is gone from its note')
        for (let i = 0; i < 20 && (await textOf(peer)).includes(u); i++) {
            await peer.keyboard.press('Control+KeyZ')
            await drawn(peer)
        }
        t.expect(!(await textOf(peer)).includes(u), 'undone on the peer')
        await arrived(t, host, peer)
        await t.within(host, async () => !(await textOf(host)).includes(u) && !(await suggestedTextOf(host)).includes(u), 5000, 'gone on the host too')
        t.eq((await suggestionBarsOf(host)).length, 0, 'no controls left on the host')
        await t.shots('undone')
        t.step('Ctrl+Shift+Z brings it back on both sides')
        await peer.keyboard.press('Control+Shift+KeyZ')
        await drawn(peer)
        await arrived(t, host, peer)
        t.log(`after redo: peer has ${(await textOf(peer)).includes(u)}, host suggested ${(await suggestedTextOf(host)).includes(u)}`)
        if ((await textOf(peer)).includes(u)) await t.within(host, async () => (await suggestedTextOf(host)).includes(u), 5000, 'redone: the host shows the suggestion again')
        await t.shots('redone')
    },
})

// ------------------------------------------------------------------------------
// Final re-pass (2026-10-31, tip dae61cc5): the peer's first click after
// joining on the kinds of control the final-fixes list did not cover (a
// player's ×, a table cell, a wikilink to a file not granted, the title
// bar's field, the live status), and the first click after a rejoin by
// reload. Each click comes as soon as the control shows.
// ------------------------------------------------------------------------------

const component = (id) => components.find((c) => c.id === id)
const final2Targets = [
    {
        id: 'player-remove',
        make: (p, u) => component('embed-youtube').make(p, u),
        target: (p) => p.locator('.ezco-mde-body .ezco-mde-player').first(),
        async click(p) {
            const card = p.locator('.ezco-mde-body .ezco-mde-player').first()
            await card.hover()
            await card.locator('.ezco-mde-player-remove').click()
        },
        what: 'the player removed, its line marked {.nopreview}',
        done: async (p) => /\{\.nopreview\}/.test(await markdownOf(p)) && (await p.locator('.ezco-mde-body .ezco-mde-player').count()) === 0,
        bothSides: true,
    },
    {
        // A link preview's card, hidden by its × (an icon button too).
        id: 'preview-hide',
        make: async (p, u) => {
            if (!(await warmPreview(p, 'https://preview.example.com/'))) throw new Error('the dev server fetched no preview of the fixture')
            await component('link-preview-ogp').make(p, u)
        },
        target: (p) => p.locator('.ezco-mde-body .ezco-mde-link-card-hide').first(),
        async click(p) {
            const card = p.locator('.ezco-mde-body .ezco-mde-link-card-hide').first()
            await card.click({ force: true })
        },
        what: 'the preview hidden, its line marked {.nopreview}',
        done: async (p) => /\{\.nopreview\}/.test(await markdownOf(p)) && (await p.locator('.ezco-mde-body .ezco-mde-link-card-hide').count()) === 0,
        bothSides: true,
    },
    {
        id: 'table-cell',
        make: (p, u) => component('table').make(p, u),
        target: (p) => p.locator('.ezco-mde-body table td, .ezco-mde-body table th').first(),
        async click(p, u) {
            await p.locator('.ezco-mde-body table td, .ezco-mde-body table th').first().click()
            await typeKeys(p, `Z${u}`)
        },
        what: 'the keys typed in the first cell',
        done: (p, u) => p.evaluate((w) => [...document.querySelectorAll('.ezco-mde-body table td, .ezco-mde-body table th')].some((c) => c.textContent.includes(w)), `Z${u}`),
        bothSides: true,
    },
    {
        // A wikilink to README.md, which the share does not grant: the
        // peer's click must show nothing of README.
        id: 'wikilink-ungranted',
        make: (p, u) => component('wikilink').make(p, u),
        target: (p) => p.locator('.ezco-mde-body [class*=wikilink]').first(),
        async click(p) {
            await p.locator('.ezco-mde-body [class*=wikilink]').first().click()
        },
        what: 'the click shows nothing of the ungranted README.md',
        boundary: true,
    },
    {
        id: 'title-bar',
        make: async () => {},
        target: (p) => p.locator('.mac-titlebar .cm-toolbar-input').first(),
        async click(p, u) {
            await p.locator('.mac-titlebar .cm-toolbar-input').first().click()
            await p.keyboard.press('Control+KeyA')
            await typeKeys(p, `q${u}`)
        },
        what: 'the keys go into the title bar’s field, not the note',
        done: async (p, u) => (await p.locator('.mac-titlebar .cm-toolbar-input').first().inputValue()).includes(`q${u}`) && !(await textOf(p)).includes(`q${u}`),
    },
    {
        id: 'live-status',
        make: async () => {},
        target: (p) => p.locator('.ezco-mde-live-status:not([hidden])').first(),
        async click(p) {
            await p.locator('.ezco-mde-live-status:not([hidden])').first().click()
        },
        what: 'the live status opens its detail',
        done: (p) => p.evaluate(() => !!document.querySelector('.ezco-mde-live-pane')),
    },
]
for (const target of final2Targets) {
    scenarios.push({
        name: `final2-first-click-${target.id}`,
        tags: ['accept', 'final2', 'item-5a'],
        open: target.open,
        async run(t) {
            const host = await t.host()
            const u = uid()
            t.step(`the host makes a ${target.id} after the list, then shares`)
            await newBlockAfterList(host)
            await target.make(host, u)
            await idle(host)
            const hostBefore = await markdownOf(host)
            const readme = target.boundary ? await host.evaluate(() => window.editor.storage.persistence.options.fs.readFile('README.md').then(String).catch(() => '')) : ''
            const { peer } = await sharedPair(t, 'edit')
            await t.within(peer, async () => (await target.target(peer).count()) >= 1, 8000, `the peer shows the ${target.id}`)
            t.step(`the peer clicks the ${target.id} at once`)
            t.log(`the peer's input held at the click: ${(await stateOf(peer)).file.loading}`)
            await target.click(peer, u)
            await idle(peer)
            await frames(peer)
            if (target.boundary) {
                await t.settled([host, peer])
                const lines = readme.split('\n').map((l) => l.trim()).filter((l) => l.length > 30).slice(0, 5)
                const text = await textOf(peer)
                t.log(`peer after the click: file ${JSON.stringify((await stateOf(peer))?.file.path)} bar ${JSON.stringify((await stateOf(peer))?.toolbar)}`)
                t.expect(lines.length > 0, 'README.md read on the host')
                t.expect(!lines.some((l) => text.includes(l.replace(/[#*`[\]]/g, '').slice(0, 30))), 'nothing of README.md in the peer’s note')
                t.expect((await stateOf(peer))?.file.path?.endsWith('sharing.md'), 'the peer still on the shared note')
                await t.within(peer, async () => /not shared with you/.test((await stateOf(peer))?.toolbar?.status ?? ''), 5000, 'the peer told the note is not shared with it')
                t.eq(await markdownOf(host), hostBefore, 'the host’s note unchanged by the click')
                if ((await stateOf(peer))?.file.path?.endsWith('README.md')) {
                    // Where the click went: the peer types there; nothing of
                    // it may reach the host’s README.md (not granted).
                    t.step('the peer types in the README.md it was taken to')
                    const words = `Peer in readme ${u}`
                    await peer.locator('.ezco-mde-body').first().click()
                    await typeKeys(peer, words)
                    await idle(peer)
                    await t.settled([host, peer])
                    const hostReadme = await host.evaluate(() => window.editor.storage.persistence.options.fs.readFile('README.md').then(String).catch(() => ''))
                    t.expect(!hostReadme.includes(words), 'the peer’s words not in the host’s README.md')
                    t.expect(!(await markdownOf(host)).includes(words), 'nor in the host’s note')
                    t.log(`the peer’s README.md now: ${JSON.stringify((await markdownOf(peer)).slice(0, 80))}; peer bar ${JSON.stringify((await stateOf(peer))?.toolbar)}`)
                    await t.shots('typed-in-readme')
                }
            } else {
                const first = await t.within(peer, (p) => target.done(p, u), 5000, `the peer’s first click: ${target.what}`)
                if (!first) {
                    // What a person does next: the same again, once the
                    // join is over. Said in the log: the first is the finding.
                    await idle(peer)
                    if (target.id === 'title-bar') t.log(`after the first: field ${JSON.stringify(await target.target(peer).inputValue())}, the note starts ${JSON.stringify((await textOf(peer)).slice(0, 40))}`)
                    await target.click(peer, u)
                    await idle(peer)
                    t.log(`the second click: ${(await target.done(peer, u)) ? 'worked' : 'did nothing either'}`)
                }
                if (target.bothSides) {
                    await arrived(t, host, peer)
                    await t.within(host, (p) => target.done(p, u), 5000, `the host shows it: ${target.what}`)
                }
            }
            await t.shots('clicked')
        },
    })
}

// The first click after a rejoin: the peer reloads (joined again by the
// kept link, live again, the input held as at the first join) and ticks
// the host's task as soon as it shows.
scenarios.push({
    name: 'final2-first-click-task-after-rejoin',
    tags: ['accept', 'final2', 'item-5a'],
    async run(t) {
        const host = await t.host()
        const u = uid()
        await hostTask(t, host, u)
        const { peer } = await sharedPair(t, 'edit')
        await t.within(peer, async () => (await stateOf(peer))?.live?.ready, 10_000, 'the peer live')
        t.step('the peer reloads')
        await peer.reload({ waitUntil: 'domcontentloaded' })
        await peer.waitForFunction(() => !!window.editor?.storage.testing, null, { timeout: 30_000 })
        await waitFor(peer, async () => (await taskBox(peer, u).count()) === 1, 20_000, 'the task back after the reload')
        t.step('the peer ticks the task at once')
        t.log(`the peer's input held at the click: ${(await stateOf(peer)).file.loading}`)
        await taskBox(peer, u).click()
        await idle(peer)
        await arrived(t, host, peer)
        await t.within(peer, async () => (await markdownOf(peer)).includes(`[x] Final task ${u}`), 5000, 'the peer’s task ticked')
        await t.within(host, async () => (await markdownOf(host)).includes(`[x] Final task ${u}`), 5000, 'the host’s task ticked')
        await t.shots('ticked')
    },
})

// ------------------------------------------------------------------------------
// Final verification (2026-10-31, tip 10da65e5): trying to break the fix
// round's claims. The title bar's field pressed at the very first frame the
// joined note shows; a suggestion's ✓/× pressed first thing after the
// host's reload; notes the share does not hold, asked for by a search's
// "Create new file", a fence and a `[[new name]]`; the first click while
// the host is typing live.
// ------------------------------------------------------------------------------

/** Paste the link into the peer's title bar and press Enter; return as
 *  soon as the joined note has any text (its first frame), not later. */
async function joinToFirstFrame(peer, link) {
    const { pasteText } = await import('./lib.mjs')
    await peer.locator('.mac-titlebar .cm-toolbar-input').first().click()
    await pasteText(peer, link)
    await waitFor(peer, () => peer.evaluate(() => [...document.querySelectorAll('.cm-search-results .cm-search-result.selected, .cm-search-results [aria-selected="true"]')].some((row) => /Open share link/.test(row.textContent ?? ''))), 5000, 'the "Open share link" prompt')
    await peer.keyboard.press('Enter')
    await waitFor(peer, async () => (await textOf(peer)).trim().length > 0, 30_000, 'the joined note’s first frame')
}
const titleField = (p) => p.locator('.mac-titlebar .cm-toolbar-input').first()

for (const how of ['click', 'no-click']) {
    scenarios.push({
        // `click`: the field pressed, Ctrl+A, keys, at the first frame.
        // `no-click`: the keys at once, the field still holding the focus
        // from the paste: the field's, never the note's.
        name: `final3-title-bar-first-frame-${how}`,
        tags: ['accept', 'final3', 'item-5a'],
        async run(t) {
            const host = await t.host()
            const peer = await t.peer()
            const { shareNote } = await import('./lib.mjs')
            const link = await shareNote(host, 'edit')
            await host.keyboard.press('Escape')
            const u = uid()
            await joinToFirstFrame(peer, link)
            const held = (await stateOf(peer)).file.loading
            const focusAtKeys = await peer.evaluate(() => (document.activeElement?.classList.contains('cm-toolbar-input') ? 'field' : document.activeElement?.closest('.ProseMirror') ? 'note' : 'other'))
            if (how === 'click') {
                await titleField(peer).click()
                await peer.keyboard.press('Control+KeyA')
            }
            await peer.keyboard.type(`q${u}`)
            t.log(`input held at the keys: ${held}; focus then ${await peer.evaluate(() => document.activeElement?.className)}`)
            await idle(peer)
            await t.settled([host, peer])
            const field = await titleField(peer).inputValue()
            const inPeer = (await markdownOf(peer)).includes(`q${u}`) || (await markdownOf(peer)).includes(u)
            const inHost = (await markdownOf(host)).includes(u)
            t.log(`field ${JSON.stringify(field)}; in the peer's note ${inPeer}; in the host's ${inHost}; heading ${JSON.stringify((await textOf(peer)).slice(0, 40))}`)
            if (how === 'click') {
                t.expect(field.includes(`q${u}`), 'the field has every key typed')
                t.expect(!inPeer && !inHost, 'none of them in the note, on either side')
            } else {
                // Where the focus is (final-fixes round 5): still the field's,
                // the keys are the field's (dropped with its text once the
                // join settles), never the note's; already in the note (the
                // join puts it there by the first frame), the note's, once,
                // at the caret, on both sides.
                t.log(`the focus at the keys: ${focusAtKeys}`)
                if (focusAtKeys === 'field') t.expect(!inPeer && !inHost, 'none of the keys in the note, on either side')
                else {
                    t.expect(inPeer && inHost, 'the keys in the note, on both sides')
                    t.eq((await markdownOf(peer)).split(`q${u}`).length - 1, 1, 'once')
                }
            }
            await t.shots('typed')
        },
    })
}

scenarios.push({
    // Keys typed straight after Enter on the pasted link, before the joined
    // note shows: the field still has the focus; an editor's are kept and
    // typed once into the note (m4 finish; final-fixes round 5 dropped them).
    name: 'final4-title-bar-keys-before-first-frame',
    tags: ['accept', 'final3', 'item-5a'],
    async run(t) {
        const host = await t.host()
        const peer = await t.peer()
        const { shareNote, pasteText } = await import('./lib.mjs')
        const link = await shareNote(host, 'edit')
        await host.keyboard.press('Escape')
        const u = uid()
        await titleField(peer).click()
        await pasteText(peer, link)
        await waitFor(peer, () => peer.evaluate(() => [...document.querySelectorAll('.cm-search-results .cm-search-result.selected, .cm-search-results [aria-selected="true"]')].some((row) => /Open share link/.test(row.textContent ?? ''))), 5000, 'the "Open share link" prompt')
        await peer.keyboard.press('Enter')
        const focus = await peer.evaluate(() => (document.activeElement?.classList.contains('cm-toolbar-input') ? 'field' : 'elsewhere'))
        await peer.keyboard.type(`b${u}`)
        await waitFor(peer, async () => (await textOf(peer)).trim().length > 0, 30_000, 'the joined note')
        await idle(peer)
        await t.settled([host, peer])
        t.log(`the focus at the keys: ${focus}; field ${JSON.stringify(await titleField(peer).inputValue())}`)
        t.eq(focus, 'field', 'the field had the focus at the keys')
        // m4 finish (the acceptance pass): an editor's keys typed in the field
        // during the join are kept and typed once into the joined note.
        t.eq((await markdownOf(peer)).split(`b${u}`).length - 1, 1, 'the keys once in the peer’s note')
        await t.within(host, async () => (await markdownOf(host)).split(`b${u}`).length - 1 === 1, 8000, 'and once on the host')
        t.eq(await titleField(peer).inputValue(), 'sharing.md', 'the field names the note')
        await t.shots('typed')
    },
})

for (const which of ['accept', 'reject']) {
    scenarios.push({
        // A commenter suggests; the host reloads (its share reopened, live
        // started again, its input held) and presses ✓ or × as soon as the
        // control shows.
        name: `final3-first-click-suggestion-${which}-after-host-reload`,
        tags: ['accept', 'final3', 'item-2', 'suggest'],
        async run(t) {
            const { host, peer } = await sharedPair(t, 'comment')
            const u = uid()
            await endOfItem3(peer)
            await typeKeys(peer, ` first press ${u}`)
            await arrived(t, host, peer)
            await t.within(host, async () => (await suggestedTextOf(host)).includes(u), 5000, 'the host shows the suggestion')
            t.step('the host reloads, presses at once')
            await host.reload({ waitUntil: 'domcontentloaded' })
            await waitFor(host, () => host.locator(`.ezco-mde-body .ezco-mde-suggestion-controls .is-${which}`).count(), 30_000, 'the control back')
            t.log(`the host's input held at the press: ${(await stateOf(host))?.file.loading}`)
            await host.locator(`.ezco-mde-body .ezco-mde-suggestion-controls .is-${which}`).first().click()
            await idle(host)
            await arrived(t, host, peer)
            const want = which === 'accept'
            await t.within(host, async () => (await suggestedTextOf(host)).includes(u) === false && (await textOf(host)).includes(u) === want, 5000, `the host’s first press: ${which}ed`)
            await t.within(peer, async () => (await suggestedTextOf(peer)).includes(u) === false && (await textOf(peer)).includes(u) === want, 5000, `the commenter sees it ${which}ed`)
            await t.shots('pressed')
        },
    })
}

scenarios.push({
    // A third person: the host shares the note a second time, Can edit, for
    // an editor, while the commenter's suggestion stands; the editor presses
    // ✓ as soon as it shows (when an editor is offered ✓ at all).
    name: 'final3-first-click-suggestion-editor-third',
    tags: ['accept', 'final3', 'item-2', 'suggest'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'comment')
        const u = uid()
        await endOfItem3(peer)
        await typeKeys(peer, ` third press ${u}`)
        await arrived(t, host, peer)
        await t.within(host, async () => (await suggestedTextOf(host)).includes(u), 5000, 'the host shows the suggestion')
        t.step('the host shares again, Can edit; an editor joins')
        const { shareNote, joinByToolbar } = await import('./lib.mjs')
        const link2 = await shareNote(host, 'edit')
        await host.keyboard.press('Escape')
        const editor = await t.side('editor')
        await joinByToolbar(editor, link2)
        const offered = await waitFor(editor, () => editor.locator('.ezco-mde-body .ezco-mde-suggestion-controls .is-accept').count(), 8000, 'a ✓ on the editor').catch(() => 0)
        t.log(`the editor is offered ✓: ${!!offered}; held ${(await stateOf(editor))?.file.loading}; commenter people ${JSON.stringify((await stateOf(peer))?.live?.people)}`)
        if (offered) {
            await editor.locator('.ezco-mde-body .ezco-mde-suggestion-controls .is-accept').first().click()
            await idle(editor)
            await t.settled([host, peer, editor])
            for (const [side, page] of [['host', host], ['commenter', peer], ['editor', editor]]) {
                await t.within(page, async () => !(await suggestedTextOf(page)).includes(u) && (await textOf(page)).includes(u), 5000, `${side}: accepted by the editor’s first press`)
            }
        } else {
            t.expect((await suggestedTextOf(editor)).includes(u), 'the editor at least shows the suggestion')
        }
        await t.shots('pressed')
    },
})

for (const mode of ['typing', 'quiet']) scenarios.push({
    // The host types a sentence live while the peer joins and ticks the
    // host's task first thing: the tick and every key arrive, once.
    // `quiet`: the same first click at the joined note's first frame, the
    // host not typing (the control).
    name: mode === 'typing' ? 'final3-first-click-while-host-types' : 'final3-first-click-first-frame-task',
    tags: ['accept', 'final3', 'item-5a'],
    async run(t) {
        const host = await t.host()
        const u = uid()
        await hostTask(t, host, u)
        const { shareNote } = await import('./lib.mjs')
        const link = await shareNote(host, 'edit')
        await host.keyboard.press('Escape')
        const peer = await t.peer()
        const words = ` host keeps typing ${u} through the join`
        await clickEnd(host, host.locator('.ezco-mde-body h1').first())
        const typing = (async () => {
            await waitFor(peer, () => peer.evaluate(() => document.activeElement?.classList.contains('cm-toolbar-input')), 10_000, 'the peer at its field').catch(() => {})
            if (mode === 'typing') await typeKeys(host, words)
        })()
        await joinToFirstFrame(peer, link)
        await waitFor(peer, async () => (await taskBox(peer, u).count()) === 1, 10_000, 'the task on the peer')
        t.log(`the peer's input held at the click: ${(await stateOf(peer)).file.loading}`)
        await taskBox(peer, u).click()
        await typing
        await idle(peer)
        await idle(host)
        await arrived(t, host, peer)
        const line = (md) => md.split('\n').find((l) => l.includes(`Final task ${u}`))
        t.log(`after: host ${JSON.stringify(line(await markdownOf(host)))} peer ${JSON.stringify(line(await markdownOf(peer)))} box ${await taskBox(peer, u).isChecked()}`)
        for (const [side, page] of [['host', host], ['peer', peer]]) {
            await t.within(page, async () => (await markdownOf(page)).includes(`[x] Final task ${u}`), 5000, `${side}: the task ticked by the first click`)
            if (mode === 'typing') t.eq((await textOf(page)).split(words.trim()).length - 1, 1, `${side}: the host’s sentence whole, once`)
        }
        // What a person does next when the first click did nothing (logged).
        if (!(await taskBox(peer, u).isChecked())) {
            await taskBox(peer, u).click()
            await idle(peer)
            t.log(`a second click ticks: ${await taskBox(peer, u).isChecked()}`)
        }
        await t.shots('ticked')
    },
})

scenarios.push({
    // A note the share does not hold, by "Create new file" in the joiner's
    // search: README.md, which the host's vault has. Never written over the
    // host's file.
    name: 'final3-ungranted-create-existing-name',
    tags: ['accept', 'final3', 'item-5b', 'item-5a'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        await t.within(peer, async () => (await stateOf(peer))?.live?.ready, 10_000, 'the peer live')
        await idle(peer)
        const readHost = (n) => host.evaluate((name) => window.editor.storage.persistence.options.fs.readFile(name).then(String).catch(() => null), n)
        const readme = await readHost('README.md')
        const rows = await paletteRows(peer, 'README.md')
        t.log(`rows ${JSON.stringify(rows)}`)
        const row = rows.findIndex((r) => r.includes('Create new file'))
        if (row < 0) return void t.log('no "Create new file" offered')
        await peer.locator('.cm-search-result-label', { hasText: 'Create new file' }).first().click()
        await idle(peer)
        const words = `Peer’s own readme ${uid()}`
        const s = await stateOf(peer)
        t.log(`after Create: file ${JSON.stringify(s?.file.path)} bar ${JSON.stringify(s?.toolbar)}`)
        if (s?.file.path?.endsWith('README.md')) {
            await peer.locator('.ezco-mde-body').first().click()
            await typeKeys(peer, words)
            await idle(peer)
        }
        await t.settled([host, peer])
        t.eq(await readHost('README.md'), readme, 'the host’s README.md untouched')
        t.expect(!(await textOf(host)).includes(words), 'nothing of it in the host’s note')
        t.log(`the host shows: ${JSON.stringify(await host.evaluate(() => document.body.innerText.match(/README[^\n]{0,80}/g)?.slice(0, 5)))}`)
        await t.shots('created')
    },
})

scenarios.push({
    // A fence naming a file the share does not hold (example.ts, in the
    // host's vault), typed by the joiner: its block reads nothing of it.
    name: 'final3-ungranted-fence',
    tags: ['accept', 'final3', 'item-5b'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        await t.within(peer, async () => (await stateOf(peer))?.live?.ready, 10_000, 'the peer live')
        await newBlockAfterList(peer)
        await typeKeys(peer, '```example.ts')
        await peer.keyboard.press('Enter')
        await idle(peer)
        await t.settled([host, peer])
        const peerBlocks = await peer.evaluate(() => [...document.querySelectorAll('.ezco-mde-body .cm-content')].map((el) => el.textContent).join('\n'))
        t.expect(!peerBlocks.includes('interface Note'), 'example.ts’s text not on the peer')
        t.expect(!(await textOf(peer)).includes('interface Note'), 'nor in its note')
        t.log(`peer bar ${JSON.stringify((await stateOf(peer))?.toolbar)}; host md tail ${JSON.stringify((await markdownOf(host)).slice(-80))}`)
        await t.shots('fence')
    },
})

scenarios.push({
    // `[[A new name]]` to a note nowhere: the joiner clicks it.
    name: 'final3-new-name-wikilink',
    tags: ['accept', 'final3', 'item-5b'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        await t.within(peer, async () => (await stateOf(peer))?.live?.ready, 10_000, 'the peer live')
        const u = uid()
        const name = `Brand new ${u}`
        await newBlockAfterList(peer)
        await typeKeys(peer, `See [[${name}`)
        await peer.keyboard.press('Escape')
        await typeKeys(peer, ']] here')
        await idle(peer)
        await t.settled([host, peer])
        t.log(`peer md tail ${JSON.stringify((await markdownOf(peer)).slice(-80))}`)
        const link = peer.locator('.ezco-mde-body [class*=wikilink]', { hasText: u }).first()
        if (!(await link.count())) return void t.expect(false, 'the wikilink drawn on the peer')
        // The caret out of the link first (a click into the link being typed
        // edits it), as a person who finished typing clicks it later.
        await clickEnd(peer, peer.locator('.ezco-mde-body h1').first())
        await link.click()
        await idle(peer)
        const s = await stateOf(peer)
        t.log(`after the click: file ${JSON.stringify(s?.file.path)} bar ${JSON.stringify(s?.toolbar)}`)
        t.expect(s?.file.path?.endsWith('sharing.md') || s?.file.path?.includes(u), 'on the shared note or a new note of that name')
        if (s?.file.path?.endsWith('sharing.md')) await t.within(peer, async () => /not shared with you/.test((await stateOf(peer))?.toolbar?.status ?? ''), 5000, 'the peer told it is not shared')
        t.expect(!(await host.evaluate((n) => window.editor.storage.persistence.options.fs.exists(`${n}.md`), name)), 'no file of that name in the host’s vault')
        t.expect((await stateOf(host))?.file.path?.endsWith('sharing.md'), 'the host still on its note')
        await t.shots('clicked')
    },
})

// ------------------------------------------------------------------------------
// The final-fixes round-4 critic: the kept press found again by its block's
// text, and the keys typed on after a join's Enter in the title bar
// ------------------------------------------------------------------------------

// Two task items of the same text; the peer presses the second at the
// joined note's first frame while the host changes the twins:
// `host-splits` splits the first into two of that same text (a third twin
// above), `host-inserts-above` makes a new task of that text above them
// without splitting, `host-edits-pressed` types into the very task pressed.
// `host-deletes-pressed` deletes the task pressed.
// The rule (final-fixes round 5): the box ticked is the one the peer
// pressed, found by its position mapped through what arrived (its own text
// typed in included); when that cannot be told (a twin appeared or went in
// the note read in whole) or the task is gone, nothing is pressed. Never
// another task.
for (const variant of ['host-splits', 'host-inserts-above', 'host-edits-pressed', 'host-deletes-pressed']) {
    scenarios.push({
        name: variant === 'host-splits' ? 'critic4-first-click-twin-tasks-host-splits' : `final4-first-click-twin-tasks-${variant}`,
        tags: ['accept', 'final3', 'item-5a', 'critic'],
        async run(t) {
            const host = await t.host()
            const u = uid()
            const twin = `Twin ${u}`
            await newBlockAfterList(host)
            await typeKeys(host, `- [ ] ${twin}`)
            await host.keyboard.press('Enter')
            await typeKeys(host, twin)
            await idle(host)
            const { shareNote } = await import('./lib.mjs')
            const link = await shareNote(host, 'edit')
            await host.keyboard.press('Escape')
            const peer = await t.peer()
            const twins = (p) => p.locator('.ezco-mde-body li', { hasText: twin })
            const lines = async (p) => (await markdownOf(p)).split('\n').filter((l) => l.includes(twin))
            // The host's caret: the start of the first twin, or the end of
            // the second (the one the peer presses).
            if (variant === 'host-edits-pressed' || variant === 'host-deletes-pressed') await clickEnd(host, twins(host).nth(1).locator('p').first())
            else {
                await twins(host).first().locator('p').first().click()
                await host.keyboard.press('Home')
            }
            const changing = (async () => {
                await waitFor(peer, () => peer.evaluate(() => document.activeElement?.classList.contains('cm-toolbar-input')), 10_000, 'the peer at its field').catch(() => {})
                if (variant === 'host-splits') {
                    await typeKeys(host, twin)
                    await host.keyboard.press('Enter')
                } else if (variant === 'host-inserts-above') {
                    await host.keyboard.press('Enter')
                    await host.keyboard.press('ArrowUp')
                    await typeKeys(host, twin)
                } else if (variant === 'host-deletes-pressed') {
                    // The line's text, then the emptied item.
                    await host.keyboard.press('Shift+Home')
                    await host.keyboard.press('Backspace')
                    await host.keyboard.press('Backspace')
                } else await typeKeys(host, ' edited')
            })()
            await joinToFirstFrame(peer, link)
            await waitFor(peer, async () => (await twins(peer).count()) >= 2, 10_000, 'the twins on the peer')
            t.log(`the peer's input held at the click: ${(await stateOf(peer)).file.loading}; twins drawn ${await twins(peer).count()}`)
            await twins(peer).nth(1).locator('input[type=checkbox]').click()
            await changing
            await idle(peer)
            await idle(host)
            await arrived(t, host, peer)
            const hostLines = await lines(host)
            t.log(`host: ${JSON.stringify(hostLines)} peer: ${JSON.stringify(await lines(peer))}`)
            const pressed = variant === 'host-edits-pressed' ? 1 : variant === 'host-deletes-pressed' ? -1 : 2
            t.eq(hostLines.length, variant === 'host-edits-pressed' ? 2 : variant === 'host-deletes-pressed' ? 1 : 3, 'the twins on the host')
            t.expect(!hostLines.some((l, i) => i !== pressed && l.includes('[x]')), 'no task ticked but the one pressed')
            // The pressed task typed in meanwhile: still it, pressed (its
            // position mapped through the edit).
            if (variant === 'host-edits-pressed') t.expect(hostLines[pressed]?.includes('[x]'), 'the pressed task, typed in meanwhile, ticked by the first click')
            t.log(`the pressed task ${hostLines[pressed]?.includes('[x]') ? 'ticked' : 'not ticked (the press dropped)'}`)
            t.eq(JSON.stringify(await lines(peer)), JSON.stringify(hostLines), 'the peer the same')
            await t.shots('ticked')
        },
    })
}

for (const how of ['click-note', 'tab', 'enter-twice', 'comment']) {
    scenarios.push({
        // After Enter on the link in the title bar, at the joined note's
        // first frame: `click-note` clicks the heading's end and types;
        // `tab` presses Tab and types; `enter-twice` presses Enter again;
        // `comment` (a commenter's link) does nothing more. What was meant
        // for the note is in it on both sides, nothing is lost silently, the
        // field ends naming the note.
        name: `critic4-join-keys-${how}`,
        tags: ['accept', 'final3', 'item-5a', 'critic'],
        async run(t) {
            const host = await t.host()
            const peer = await t.peer()
            const { shareNote } = await import('./lib.mjs')
            const link = await shareNote(host, how === 'comment' ? 'comment' : 'edit')
            await host.keyboard.press('Escape')
            const u = uid()
            const keys = `k${u}`
            await joinToFirstFrame(peer, link)
            t.log(`held at the first frame: ${(await stateOf(peer)).file.loading}; focus ${await peer.evaluate(() => document.activeElement?.className)}`)
            if (how === 'click-note') {
                await clickEnd(peer, peer.locator('.ezco-mde-body h1').first()).catch(async () => peer.locator('.ezco-mde-body h1').first().click())
                await typeKeys(peer, keys)
            } else if (how === 'tab') {
                await peer.keyboard.press('Tab')
                await typeKeys(peer, keys)
            } else if (how === 'enter-twice') {
                await peer.keyboard.press('Enter')
            }
            await idle(peer)
            await arrived(t, host, peer)
            const field = await titleField(peer).inputValue()
            const inPeer = (await markdownOf(peer)).includes(keys)
            const inHost = (await markdownOf(host)).includes(keys) || (await suggestedTextOf(host)).includes(keys)
            t.log(`field ${JSON.stringify(field)}; keys in peer ${inPeer} host ${inHost}; focus ${await peer.evaluate(() => document.activeElement?.className)}; live ${JSON.stringify((await stateOf(peer))?.live?.ready)}`)
            if (how === 'click-note') {
                t.expect(inPeer && inHost, 'the keys typed after a click into the note are in it, on both sides')
                t.eq((await markdownOf(peer)).split(keys).length - 1, 1, 'once')
            }
            if (how === 'tab') {
                // The focus in the note (the join put it there, Tab kept it
                // or moved it): the keys are the note's, typed once at the
                // caret, on both sides (final-fixes round 5).
                t.expect(inPeer && inHost, 'the keys typed after Tab are in the note, on both sides')
                t.eq((await markdownOf(peer)).split(keys).length - 1, 1, 'once')
            }
            t.eq(field, 'sharing.md', 'the field names the note (not the link)')
            if (how === 'enter-twice' || how === 'comment') {
                t.step('the peer types in the note')
                const words = ` peer ${u} after the join`
                await typeAt(peer, peer.locator('.ezco-mde-body p').filter({ hasText: /\S/ }).last(), words)
                await t.within(host, async () => (await textOf(host)).includes(words.trim()) || (await suggestedTextOf(host)).includes(words.trim()), 8000, 'the host shows the peer’s words')
                await arrived(t, host, peer)
                const count = ((await textOf(host)) + (await suggestedTextOf(host))).split(words.trim()).length - 1
                t.log(`host has the words ${count} time(s); people ${JSON.stringify((await stateOf(host))?.live?.people)}`)
                t.expect(count >= 1 && !(await textOf(host)).split(words.trim())[2], 'the words once on the host')
                t.eq((await stateOf(host))?.live?.people.filter((p) => !p.away).length, 1, 'one peer on the host')
            }
            await t.shots(how)
        },
    })
}

// ------------------------------------------------------------------------------
// Final verification 2 (2026-10-31, tip 01b00ecb): trying to break round
// 4. The kept first press with the host editing the very block clicked, in
// two blocks by turns, and on a task inside a quote and a callout; keys
// typed blind after Enter on the link (commenter and editor, fast and real
// timing); Enter, a click into the note, then keys.
// ------------------------------------------------------------------------------

/** The host's task, made after the list: plain, in a quote, in a callout. */
async function hostTaskIn(host, u, where) {
    await newBlockAfterList(host)
    if (where === 'quote') await typeKeys(host, `> - [ ] Final task ${u}`)
    else if (where === 'callout') {
        await typeKeys(host, '> ')
        await typeKeys(host, `[!note] Box ${u}`)
        await host.keyboard.press('Enter')
        await typeKeys(host, `- [ ] Final task ${u}`)
    } else await typeKeys(host, `- [ ] Final task ${u}`)
    await idle(host)
}

const typingPlaces = {
    // The heading, as in final3-first-click-while-host-types.
    heading: async (host) => { await clickEnd(host, host.locator('.ezco-mde-body h1').first()) },
    // The task's own line: the block the peer clicks.
    'same-block': async (host, u) => { await clickEnd(host, host.locator('.ezco-mde-body li', { hasText: `Final task ${u}` }).locator('p').first()) },
}

for (const [id, where, place] of [['same-block', 'plain', 'same-block'], ['two-blocks', 'plain', 'two'], ['quote', 'quote', 'heading'], ['callout', 'callout', 'heading']]) {
    scenarios.push({
        name: `final4-first-click-${id}-while-host-types`,
        // An edit to the clicked block itself once dropped the kept press
        // (round 4's limit); its position mapped, it is pressed (round 5).
        tags: ['accept', 'final4', 'item-5a'],
        async run(t) {
            const host = await t.host()
            const u = uid()
            await hostTaskIn(host, u, where)
            t.log(`the host's task: ${JSON.stringify((await markdownOf(host)).split('\n').filter((l) => l.includes(u)))}`)
            const { shareNote } = await import('./lib.mjs')
            const link = await shareNote(host, 'edit')
            await host.keyboard.press('Escape')
            const peer = await t.peer()
            const first = ` typed ${u} one`
            const second = ` typed ${u} two`
            if (place === 'two') await typingPlaces.heading(host, u)
            else await typingPlaces[place](host, u)
            const typing = (async () => {
                await waitFor(peer, () => peer.evaluate(() => document.activeElement?.classList.contains('cm-toolbar-input')), 10_000, 'the peer at its field').catch(() => {})
                if (place === 'two') {
                    // By turns: the heading, then item 2's end, then the
                    // heading again: two blocks edited through the join.
                    await typeKeys(host, first)
                    await clickEnd(host, host.locator('.ezco-mde-body ol > li').nth(1).locator('p').last())
                    await typeKeys(host, second)
                } else await typeKeys(host, first + second)
            })()
            await joinToFirstFrame(peer, link)
            await waitFor(peer, async () => (await taskBox(peer, u).count()) === 1, 10_000, 'the task on the peer')
            t.log(`the peer's input held at the click: ${(await stateOf(peer)).file.loading}`)
            await taskBox(peer, u).click()
            await typing
            await idle(peer)
            await idle(host)
            await arrived(t, host, peer)
            const line = (md) => md.split('\n').find((l) => l.includes(`Final task ${u}`))
            t.log(`after: host ${JSON.stringify(line(await markdownOf(host)))} peer ${JSON.stringify(line(await markdownOf(peer)))}`)
            for (const [side, page] of [['host', host], ['peer', peer]]) {
                await t.within(page, async () => /\[x\]/.test(line(await markdownOf(page)) ?? ''), 5000, `${side}: the task ticked by the first click`)
                const text = await textOf(page)
                t.eq(text.split(first.trim()).length - 1, 1, `${side}: the host’s first words whole, once`)
                t.eq(text.split(second.trim()).length - 1, 1, `${side}: the host’s second words whole, once`)
            }
            if (!(await taskBox(peer, u).isChecked())) {
                await taskBox(peer, u).click()
                await idle(peer)
                t.log(`a second click ticks: ${await taskBox(peer, u).isChecked()}`)
            }
            await t.shots('ticked')
        },
    })
}

for (const rights of ['comment', 'edit']) {
    for (const timing of ['fast', 'real']) {
        scenarios.push({
            // Keys typed blind straight after Enter on the link: a
            // commenter's in neither note (the field says why); an editor's
            // once in the joined note (m4 finish); the field ends naming it.
            name: `final4-blind-keys-${rights}-${timing}`,
            tags: ['accept', 'final4', 'item-1'],
            timing,
            timeout: 120_000,
            async run(t) {
                const host = await t.host()
                const peer = await t.peer()
                const { shareNote } = await import('./lib.mjs')
                const link = await shareNote(host, rights)
                await host.keyboard.press('Escape')
                const u = uid()
                await peer.locator('.mac-titlebar .cm-toolbar-input').first().click()
                const { pasteText } = await import('./lib.mjs')
                await pasteText(peer, link)
                await waitFor(peer, () => peer.evaluate(() => [...document.querySelectorAll('.cm-search-results .cm-search-result.selected, .cm-search-results [aria-selected="true"]')].some((row) => /Open share link/.test(row.textContent ?? ''))), 5000, 'the prompt')
                await peer.keyboard.press('Enter')
                // At once: no wait for the note.
                await peer.keyboard.type(`blind${u}`)
                await waitFor(peer, async () => (await textOf(peer)).trim().length > 0, 30_000, 'the joined note')
                await idle(peer)
                await t.settled([host, peer])
                const field = await titleField(peer).inputValue()
                t.log(`field ${JSON.stringify(field)}; peer note has ${(await markdownOf(peer)).includes(u)}; host ${(await markdownOf(host)).includes(u)}; suggested on host ${(await suggestedTextOf(host)).includes(u)}`)
                if (rights === 'edit') {
                    // m4 finish, the acceptance pass: an editor's keys typed in
                    // the field during the join are kept and typed once into
                    // the joined note (a paragraph of their own), on both sides.
                    t.eq((await markdownOf(peer)).split(`blind${u}`).length - 1, 1, 'in the peer’s note once')
                    await t.within(host, async () => (await markdownOf(host)).split(`blind${u}`).length - 1 === 1, 8000, 'in the host’s note once')
                } else {
                    t.expect(!(await markdownOf(peer)).includes(u) && !(await textOf(peer)).includes(u), 'not in the peer’s note')
                    t.expect(!(await markdownOf(host)).includes(u) && !(await suggestedTextOf(host)).includes(u), 'not in the host’s note, nor suggested')
                }
                await t.within(peer, async () => (await titleField(peer).inputValue()) === 'sharing.md', 8000, 'the field names the note once joined')
                await t.shots('blind')
            },
        })
    }
    scenarios.push({
        // Enter on the link, a click into the note as soon as it shows, then
        // keys: they reach the host (live for an editor, as a suggestion for
        // a commenter).
        name: `final4-click-into-note-then-type-${rights}`,
        tags: ['accept', 'final4', 'item-1'],
        async run(t) {
            const host = await t.host()
            const peer = await t.peer()
            const { shareNote } = await import('./lib.mjs')
            const link = await shareNote(host, rights)
            await host.keyboard.press('Escape')
            const u = uid()
            await joinToFirstFrame(peer, link)
            t.log(`held at the click: ${(await stateOf(peer)).file.loading}`)
            await peer.locator('.ezco-mde-body ol > li').nth(2).locator('p').last().click()
            await peer.keyboard.press('End')
            await peer.keyboard.type(` clicked${u}`)
            await idle(peer)
            await arrived(t, host, peer)
            const onHost = async () => (await textOf(host)).includes(`clicked${u}`) || (await suggestedTextOf(host)).includes(`clicked${u}`)
            t.log(`peer note ${(await textOf(peer)).includes(`clicked${u}`)}; host text ${(await textOf(host)).includes(`clicked${u}`)} suggested ${(await suggestedTextOf(host)).includes(`clicked${u}`)}`)
            await t.within(peer, async () => (await textOf(peer)).includes(`clicked${u}`), 5000, 'the keys in the peer’s note, whole')
            await t.within(host, onHost, 8000, rights === 'edit' ? 'the host shows them' : 'the host shows them as a suggestion')
            if (rights === 'comment') await t.within(host, async () => (await suggestedTextOf(host)).includes(`clicked${u}`), 3000, 'as a suggestion')
            await t.shots('typed')
        },
    })
}

// The final-fixes round 5: the same concurrency without a join. Both sides
// live and settled; the host types at the end of its task's line while the
// peer ticks the box: the tick and every word of the host's, on both sides.
scenarios.push({
    name: 'final5-tick-while-host-types-in-line',
    tags: ['accept', 'final4', 'item-5a'],
    async run(t) {
        const host = await t.host()
        const u = uid()
        await hostTask(t, host, u)
        const { peer } = await sharedPair(t, 'edit')
        await t.within(peer, async () => (await stateOf(peer))?.live?.ready, 10_000, 'the peer live')
        await arrived(t, host, peer)
        const words = ` typed ${u} one typed ${u} two`
        await clickEnd(host, host.locator('.ezco-mde-body li', { hasText: `Final task ${u}` }).locator('p').first())
        const typing = typeKeys(host, words)
        await taskBox(peer, u).click()
        await typing
        await idle(peer)
        await idle(host)
        await arrived(t, host, peer)
        const line = (md) => md.split('\n').find((l) => l.includes(`Final task ${u}`))
        t.log(`after: host ${JSON.stringify(line(await markdownOf(host)))} peer ${JSON.stringify(line(await markdownOf(peer)))}`)
        for (const [side, page] of [['host', host], ['peer', peer]]) {
            t.expect(/\[x\]/.test(line(await markdownOf(page)) ?? ''), `${side}: ticked`)
            t.expect((line(await markdownOf(page)) ?? '').includes(words.trim()), `${side}: the host’s words whole`)
        }
        await t.shots('ticked')
    },
})

// ------------------------------------------------------------------------------
// Final verification 3 (2026-10-31, tip 99f7acad): two peers ticking twin
// tasks at once; the host ticking while a peer types in that line; keys at
// the joined note's first frame (commenter and editor, both timings) and
// after Tab as a commenter, judged by where the focus was.
// ------------------------------------------------------------------------------

scenarios.push({
    name: 'final5-two-peers-tick-twins-at-once',
    tags: ['accept', 'final5', 'item-5a'],
    async run(t) {
        const host = await t.host()
        const u = uid()
        const twin = `Twin ${u}`
        await newBlockAfterList(host)
        await typeKeys(host, `- [ ] ${twin}`)
        await host.keyboard.press('Enter')
        await typeKeys(host, twin)
        await idle(host)
        const { shareNote, joinByToolbar } = await import('./lib.mjs')
        const link = await shareNote(host, 'edit')
        await host.keyboard.press('Escape')
        const a = await t.peer()
        const b = await t.side('peer2')
        await joinByToolbar(a, link)
        await joinByToolbar(b, link)
        for (const p of [a, b]) await t.within(p, async () => (await stateOf(p))?.live?.ready, 10_000, 'live')
        await t.settled([host, a, b])
        const twins = (p) => p.locator('.ezco-mde-body li', { hasText: twin })
        t.step('peer A ticks the first twin, peer B the second, at once')
        await Promise.all([twins(a).nth(0).locator('input[type=checkbox]').click(), twins(b).nth(1).locator('input[type=checkbox]').click()])
        await Promise.all([idle(a), idle(b)])
        await t.settled([host, a, b])
        const lines = async (p) => (await markdownOf(p)).split('\n').filter((l) => l.includes(twin))
        const want = await lines(host)
        t.log(`host ${JSON.stringify(want)}`)
        t.eq(want.length, 2, 'two twins on the host')
        t.expect(want.every((l) => l.includes('[x]')), 'both ticked on the host')
        for (const [side, p] of [['A', a], ['B', b]]) t.eq(await lines(p), want, `peer ${side} the same`)
        await t.shots('ticked')
    },
})

scenarios.push({
    // The reverse of final5-tick-while-host-types-in-line: the peer types
    // at the end of the host's task line while the host ticks its box.
    name: 'final5-host-ticks-while-peer-types-in-line',
    tags: ['accept', 'final5', 'item-5a'],
    async run(t) {
        const host = await t.host()
        const u = uid()
        await hostTask(t, host, u)
        const { peer } = await sharedPair(t, 'edit')
        await t.within(peer, async () => (await stateOf(peer))?.live?.ready, 10_000, 'the peer live')
        await arrived(t, host, peer)
        const words = ` peer ${u} one peer ${u} two`
        await clickEnd(peer, peer.locator('.ezco-mde-body li', { hasText: `Final task ${u}` }).locator('p').first())
        const typing = typeKeys(peer, words)
        await taskBox(host, u).click()
        await typing
        await idle(peer)
        await idle(host)
        await arrived(t, host, peer)
        const line = (md) => md.split('\n').find((l) => l.includes(`Final task ${u}`))
        t.log(`after: host ${JSON.stringify(line(await markdownOf(host)))} peer ${JSON.stringify(line(await markdownOf(peer)))}`)
        for (const [side, page] of [['host', host], ['peer', peer]]) {
            t.expect(/\[x\]/.test(line(await markdownOf(page)) ?? ''), `${side}: ticked`)
            t.expect((line(await markdownOf(page)) ?? '').includes(words.trim()), `${side}: the peer’s words whole in the line`)
        }
        t.expect(!(await markdownOf(host)).split('\n').some((l) => !l.includes(`Final task ${u}`) && l.includes(`peer ${u}`)), 'none of the peer’s words in another line')
        await t.shots('ticked')
    },
})

for (const rights of ['comment', 'edit']) {
    for (const how of ['first-frame-fast', 'first-frame-real', 'tab']) {
        if (how === 'tab' && rights === 'edit') continue // critic4-join-keys-tab
        scenarios.push({
            // Keys at the joined note's first frame, no click (or Tab then
            // keys): where the focus was decides. In the field: in neither
            // note. In the note: in it once at the caret, on both sides (a
            // suggestion for a commenter). Never split, never twice.
            name: `final5-keys-${how}-${rights}`,
            tags: ['accept', 'final5', 'item-1'],
            timing: how === 'first-frame-real' ? 'real' : 'fast',
            timeout: 120_000,
            async run(t) {
                const host = await t.host()
                const peer = await t.peer()
                const { shareNote } = await import('./lib.mjs')
                const link = await shareNote(host, rights)
                await host.keyboard.press('Escape')
                const u = uid()
                const keys = `k${u}`
                await joinToFirstFrame(peer, link)
                if (how === 'tab') await peer.keyboard.press('Tab')
                const focus = await peer.evaluate(() => (document.activeElement?.closest('.ezco-mde-body') ? 'note' : document.activeElement?.classList.contains('cm-toolbar-input') ? 'field' : document.activeElement?.tagName ?? ''))
                await peer.keyboard.type(keys)
                await idle(peer)
                await arrived(t, host, peer)
                const peerCount = (await markdownOf(peer)).split(keys).length - 1
                const onHost = (await markdownOf(host)).includes(keys) || (await suggestedTextOf(host)).includes(keys)
                const field = await titleField(peer).inputValue()
                t.log(`focus at the keys: ${focus}; in the peer's note ${peerCount}×; on the host ${onHost}; field ${JSON.stringify(field)}`)
                if (focus === 'note') {
                    t.eq(peerCount, 1, 'in the peer’s note once')
                    t.expect(onHost, rights === 'edit' ? 'on the host' : 'on the host, as a suggestion')
                    if (rights === 'comment') t.expect((await suggestedTextOf(host)).includes(keys), 'as a suggestion')
                } else {
                    t.eq(peerCount, 0, 'not in the peer’s note')
                    t.expect(!onHost, 'not on the host')
                }
                // Partial keys anywhere (split between field and note).
                t.expect(!(await markdownOf(peer)).includes(u) || peerCount === 1, 'not split')
                await t.within(peer, async () => (await titleField(peer).inputValue()) === 'sharing.md', 8000, 'the field names the note')
                await t.shots('keys')
            },
        })
    }
}

// ------------------------------------------------------------------------------
// The final-fixes round-5 critic: the carried press, the carried caret, keys
// with a selection while held
// ------------------------------------------------------------------------------

for (const variant of ['other-made-twin', 'both-twins-edited']) {
    scenarios.push({
        // Tasks A and B; the peer presses B at the joined note's first frame
        // while the host: `other-made-twin` turns A's text into B's;
        // `both-twins-edited` (A and B of one text) types into both. Never A
        // ticked. (A move of B above A by cut and paste is not here: the
        // host's clipboard holds the share link the scenario copied.)
        name: `critic5-first-click-${variant}`,
        // (m4 finish, item 1: the bounded look; see accept-finish's twin cases.)
        ...(variant === 'other-made-twin' ? { open: 'reproduced once on the merge (Firefox) and once by finish-twin-concurrent-press, then failing 2 of 3 in Firefox in the m4 cleanup (Chromium 3 of 3 passing): the joiner’s replayed press on task B while the host retypes task A into B’s text ends with one ticked item holding both paragraphs, on both sides; the press is needed (finish-twin-concurrent-none passes), the host’s half alone is fine; not traced (m4 finish, item 1’s bounded hour)' } : {}),
        tags: ['accept', 'final3', 'item-5a', 'critic'],
        async run(t) {
            const host = await t.host()
            const u = uid()
            const a = variant === 'both-twins-edited' ? `Same ${u}` : `Alpha ${u}`
            const b = variant === 'both-twins-edited' ? `Same ${u}` : `Bravo ${u}`
            await newBlockAfterList(host)
            await typeKeys(host, `- [ ] ${a}`)
            await host.keyboard.press('Enter')
            await typeKeys(host, b)
            await idle(host)
            const { shareNote } = await import('./lib.mjs')
            const link = await shareNote(host, 'edit')
            await host.keyboard.press('Escape')
            const peer = await t.peer()
            const items = (p) => p.locator('.ezco-mde-body li').filter({ hasText: new RegExp(`(Alpha|Bravo|Same) ${u}`) })
            const lines = async (p) => (await markdownOf(p)).split('\n').filter((l) => l.includes(u))
            await clickEnd(host, items(host).first().locator('p').first())
            const changing = (async () => {
                await waitFor(peer, () => peer.evaluate(() => document.activeElement?.classList.contains('cm-toolbar-input')), 10_000, 'the peer at its field').catch(() => {})
                if (variant === 'other-made-twin') {
                    await host.keyboard.press('Shift+Home')
                    await typeKeys(host, b)
                } else {
                    await typeKeys(host, ' one')
                    await host.keyboard.press('ArrowDown')
                    await host.keyboard.press('End')
                    await typeKeys(host, ' two')
                }
            })()
            await joinToFirstFrame(peer, link)
            await waitFor(peer, async () => (await items(peer).count()) >= 2, 10_000, 'the tasks on the peer')
            t.log(`held at the click: ${(await stateOf(peer)).file.loading}`)
            await items(peer).nth(1).locator('input[type=checkbox]').click()
            await changing
            await idle(peer)
            await idle(host)
            await arrived(t, host, peer)
            const hostLines = await lines(host)
            t.log(`host: ${JSON.stringify(hostLines)} peer: ${JSON.stringify(await lines(peer))}`)
            const aLine = hostLines[0]
            t.expect(!aLine?.includes('[x]'), 'task A (not pressed) not ticked')
            t.eq(JSON.stringify(await lines(peer)), JSON.stringify(hostLines), 'the peer the same')
            await t.shots('ticked')
        },
    })
}

scenarios.push({
    // The host types in a paragraph; the peer deletes that paragraph whole;
    // the host types on. Its keys land once, on both sides, in the note.
    name: 'critic5-caret-peer-deletes-host-block',
    tags: ['accept', 'final3', 'critic'],
    async run(t) {
        const host = await t.host()
        const u = uid()
        await newBlockAfterList(host)
        await typeKeys(host, `Doomed ${u} line`)
        await host.keyboard.press('Enter')
        await typeKeys(host, `Kept ${u} line`)
        await idle(host)
        const { peer } = await sharedPair(t, 'edit')
        await t.within(peer, async () => (await stateOf(peer))?.live?.ready, 10_000, 'the peer live')
        await idle(peer)
        t.step('the host types in the doomed paragraph; the peer deletes it')
        await clickEnd(host, host.locator('.ezco-mde-body p', { hasText: `Doomed ${u}` }).first())
        await typeKeys(host, ' a')
        await arrived(t, host, peer)
        await clickEnd(peer, peer.locator('.ezco-mde-body p', { hasText: `Doomed ${u}` }).first())
        await peer.keyboard.press('Shift+Home')
        await peer.keyboard.press('Backspace')
        await peer.keyboard.press('Backspace')
        await arrived(t, host, peer)
        t.log(`host after the delete: ${JSON.stringify((await markdownOf(host)).split('\n').filter((l) => l.includes(u)))} caret ${await host.evaluate(() => window.editor.state.selection.head)}`)
        t.step('the host types on')
        await typeKeys(host, `zz${u}`)
        await arrived(t, host, peer)
        const hostMd = await markdownOf(host)
        const peerMd = await markdownOf(peer)
        t.log(`host: ${JSON.stringify(hostMd.split('\n').filter((l) => l.includes(u)))}`)
        t.eq(hostMd.split(`zz${u}`).length - 1, 1, 'the host’s keys once on the host')
        t.eq(peerMd.split(`zz${u}`).length - 1, 1, 'and once on the peer')
        t.expect(hostMd.includes(`Kept ${u} line`), 'the other paragraph whole')
        await t.shots('typed-on')
    },
})

scenarios.push({
    // The host selects a word in its task's line; the peer ticks the task;
    // the host types a letter over its selection: the word replaced in the
    // task, nothing elsewhere.
    name: 'critic5-selection-across-remote-tick',
    tags: ['accept', 'final3', 'critic'],
    async run(t) {
        const host = await t.host()
        const u = uid()
        await hostTask(t, host, u)
        const { peer } = await sharedPair(t, 'edit')
        await t.within(peer, async () => (await taskBox(peer, u).count()) === 1 && (await stateOf(peer))?.live?.ready, 10_000, 'the peer live with the task')
        await idle(peer)
        t.step('the host selects "task" in its line; the peer ticks the box')
        // The task's last word (its id) selected by the keyboard.
        await clickEnd(host, host.locator('.ezco-mde-body li', { hasText: `Final task ${u}` }).locator('p').first())
        await host.keyboard.press('Control+Shift+ArrowLeft')
        await selectionRead(host)
        const selected = await host.evaluate(() => { const s = window.editor.state.selection; return window.editor.state.doc.textBetween(s.from, s.to) })
        t.log(`host selected ${JSON.stringify(selected)}`)
        // (Not by its whole text: the host's caret label, drawn at the
        // selection's head, splits it on the peer.)
        await peer.locator('.ezco-mde-body li', { hasText: 'Final task' }).locator('input[type=checkbox]').first().click()
        await t.within(host, async () => (await markdownOf(host)).includes(`[x] Final task ${u}`) || (await markdownOf(host)).includes(`[x] Final`), 5000, 'the host shows the tick')
        const after = await host.evaluate(() => { const s = window.editor.state.selection; return window.editor.state.doc.textBetween(s.from, s.to) })
        t.log(`host's selection after the tick: ${JSON.stringify(after)}`)
        t.step('the host types over its selection')
        await typeKeys(host, 'Q')
        await arrived(t, host, peer)
        const line = (await markdownOf(host)).split('\n').find((l) => l.includes('Final task'))
        t.log(`host line: ${JSON.stringify(line)}`)
        t.eq(after, selected, 'the selection kept across the tick')
        t.expect(line === `* [x] Final task Q`, 'the selected word replaced by Q in the ticked task')
        t.eq((await markdownOf(host)).split('Q').length, (await markdownOf(peer)).split('Q').length, 'the peer the same')
        await t.shots('typed')
    },
})

scenarios.push({
    // At the joined note's first frame (held) the peer double-clicks a word
    // of the heading and types: the word replaced once, on both sides.
    name: 'critic5-join-keys-over-selection',
    tags: ['accept', 'final3', 'item-5a', 'critic'],
    async run(t) {
        const host = await t.host()
        const peer = await t.peer()
        const { shareNote } = await import('./lib.mjs')
        const link = await shareNote(host, 'edit')
        await host.keyboard.press('Escape')
        const u = uid()
        await joinToFirstFrame(peer, link)
        t.log(`held at the first frame: ${(await stateOf(peer)).file.loading}`)
        await peer.locator('.ezco-mde-body h1').first().dblclick({ position: { x: 30, y: 20 } })
        t.log(`selected ${JSON.stringify(await peer.evaluate(() => window.getSelection()?.toString()))}`)
        await typeKeys(peer, `R${u}`)
        await idle(peer)
        await arrived(t, host, peer)
        const h1 = async (p) => (await markdownOf(p)).split('\n').find((l) => l.startsWith('# '))
        t.log(`host h1 ${JSON.stringify(await h1(host))} peer h1 ${JSON.stringify(await h1(peer))}`)
        t.eq((await markdownOf(host)).split(`R${u}`).length - 1, 1, 'the keys once on the host')
        t.eq(await h1(peer), await h1(host), 'the peer the same')
        t.eq(await h1(host), `# R${u} a note, live`, 'typed over the word selected in the heading')
        await t.shots('typed')
    },
})

// The final-fixes round 6: the same keys over a selection made at the
// joined note's first frame by a drag across "Sharing", or by Shift+End
// from the heading's start; typed once over it, on both sides.
for (const how of ['drag', 'shift-end']) {
    scenarios.push({
        name: `final6-join-keys-over-selection-${how}`,
        tags: ['accept', 'final3', 'item-5a', 'final-fixes'],
        async run(t) {
            const host = await t.host()
            const peer = await t.peer()
            const { shareNote } = await import('./lib.mjs')
            const link = await shareNote(host, 'edit')
            await host.keyboard.press('Escape')
            const u = uid()
            await joinToFirstFrame(peer, link)
            t.log(`held at the first frame: ${(await stateOf(peer)).file.loading}`)
            // The word "Sharing" (the heading's first) as drawn now.
            const word = await peer.evaluate(() => {
                const h1 = document.querySelector('.ezco-mde-body h1')
                const walker = document.createTreeWalker(h1, NodeFilter.SHOW_TEXT)
                const text = walker.nextNode()
                const range = document.createRange()
                range.setStart(text, 0)
                range.setEnd(text, 'Sharing'.length)
                const r = range.getBoundingClientRect()
                return { left: r.left, right: r.right, y: r.top + r.height / 2 }
            })
            if (how === 'drag') {
                await peer.mouse.move(word.left + 1, word.y)
                await peer.mouse.down()
                await peer.mouse.move((word.left + word.right) / 2, word.y)
                await peer.mouse.move(word.right - 1, word.y)
                await peer.mouse.up()
            } else {
                await peer.mouse.click(word.left + 1, word.y)
                await peer.keyboard.press('Home')
                await peer.keyboard.press('Shift+End')
            }
            t.log(`selected ${JSON.stringify(await peer.evaluate(() => window.getSelection()?.toString()))}`)
            await typeKeys(peer, `R${u}`)
            await idle(peer)
            await arrived(t, host, peer)
            const h1 = async (p) => (await markdownOf(p)).split('\n').find((l) => l.startsWith('# '))
            t.log(`host h1 ${JSON.stringify(await h1(host))} peer h1 ${JSON.stringify(await h1(peer))}`)
            t.eq((await markdownOf(host)).split(`R${u}`).length - 1, 1, 'the keys once on the host')
            t.eq(await h1(peer), await h1(host), 'the peer the same')
            const want = how === 'drag' ? new RegExp(`^# R${u} a note, live$`) : new RegExp(`^# R${u}$`)
            t.expect(want.test((await h1(host)) ?? ''), `typed over what was selected (${want})`)
            await t.shots('typed')
        },
    })
}

