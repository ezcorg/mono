// SPDX-License-Identifier: AGPL-3.0-only
// What item B's capture script (B.mjs) and its census (B-census.mjs) share:
// the browser, the demo opened as eznote shows it (the workspace, the
// window as large as the viewport), a small vault of our own written
// through the demo's file system, the conditions (design, theme, width),
// and the helpers a scene is written with.
//
// The pair this item compares is not before/after in time but the two
// designs of one tree: `lines` (today's look, the default) and `none`
// (borderless), chosen by the setting `appearance.borders`.
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(here, '../../..')
export const { chromium } = createRequire(path.join(repo, 'src/typescript/markdown-editor/package.json'))('playwright')

const args = process.argv.slice(2)
export const opt = (name, fallback) => {
    const i = args.indexOf(name)
    return i >= 0 ? args[i + 1] : fallback
}
export const flag = (name) => args.includes(name)

/** The demo's dev server (`pnpm dev` in markdown-editor). */
export const BASE = opt('--base', 'http://127.0.0.1:5182/')
/** Only the scenes named (`--scene menu,palette`: a name's start is enough). */
const SCENE = opt('--scene', '')
/** Only the conditions named (`--only none-dark`, `--only narrow`). */
const ONLY = opt('--only', '')
/** Only one design (`--design lines`): a tree from before the setting
 *  has only `lines` to show. */
const DESIGN = opt('--design', '')

export const HEIGHT = 900
/** The moment every page believes it is (the vault's comments are four
 *  days before it). */
export const NOW = '2026-11-24T10:00:00Z'
export const CONDITIONS = ['lines', 'none']
    .flatMap((design) => ['light', 'dark'].flatMap((theme) => [1400, 700].map((width) => ({ design, theme, width, tag: `${design}-${theme}${width < 1000 ? '-narrow' : ''}` }))))
    .filter((c) => (!DESIGN || c.design === DESIGN) && (!ONLY || ONLY.split(',').some((o) => `${c.tag}${c.width < 1000 ? '' : '-wide'}`.includes(o))))

export const wanted = (name) => !SCENE || SCENE.split(',').some((s) => name.startsWith(s))

// ------------------------------------------------------------------------------
// The vault: an orchard's notes, with one of everything the chrome frames
// ------------------------------------------------------------------------------

export const NOTE = 'Orchard notes.md'
export const PLAN = 'Pruning plan.md'
export const MAP = 'Orchard map.md'
export const EMBEDS = 'Winter jobs.md'
export const TALKS = 'Talks to watch.md'
export const FILES = {
    [NOTE]: [
        '# Orchard notes',
        '',
        'Twelve trees stand between the gate and the hawthorn hedge. Most of the work waits until the leaves are down, but two jobs cannot: the Bramley wants its water shoots out, and the [nursery](https://hedgerow.example/orders) wants an answer about rootstocks.',
        '',
        '> [!note] Before the first frost',
        '> Wrap the two youngest trunks, and lift the mulch away from the bark.',
        '',
        '| Tree | Variety | Planted | Last pruned |',
        '| --- | --- | --- | --- |',
        '| A1 | Bramley | 1998 | January |',
        '| A2 | Egremont Russet | 2004 | January |',
        '| B1 | Discovery | 2016 | not yet |',
        '',
        'The order of work follows the [[Orchard map]], and the cuts are counted by a small script:',
        '',
        '```ts tally.ts',
        'type Cut = { tree: string; limbs: number }',
        '',
        'export function tally(cuts: Cut[]): number {',
        '    return cuts.reduce((sum, cut) => sum + cut.limbs, 0)',
        '}',
        '```',
        '```sh',
        'pnpm tally --season winter',
        '```',
        '',
        '```doodle orchard-rows.svg',
        '```',
        '',
        '- [x] Secateurs, cleaned and sharpened',
        '- [ ] The long-handled loppers',
        '- [ ] A pruning saw for anything over 2 cm',
        '',
        '---',
        '',
        'Is it worth grafting a second variety onto the Bramley? Marek thinks so; the research is less sure.',
        '',
    ].join('\n'),
    [PLAN]: [
        '## Tools and timing',
        '',
        'Most of the work waits until the leaves are down, but two jobs cannot.',
        '',
        '- Secateurs, cleaned and sharpened',
        '- The long-handled loppers',
        '    - New blades ordered from Hedgerow nursery',
        '- A pruning saw for anything over 2 cm',
        '',
        'Cut the hawthorn back before the birds start nesting in March.',
        '',
    ].join('\n'),
    [MAP]: ['# Orchard map', '', 'Where each tree stands, drawn from the gate. The [[Pruning plan]] follows this order.', '', '## The upper row', '', 'Bramley, Egremont Russet, and a gap where the old pear stood.', '', '## The lower row', '', 'Discovery and the two youngest.', ''].join('\n'),
    [EMBEDS]: ['# Winter jobs', '', 'The plan as it stands, kept in its own note:', '', '![[Pruning plan]]', '', 'Everything else waits for the thaw.', ''].join('\n'),
    // A provider's player as its card (not loaded: the card is drawn from
    // the address alone, nothing is fetched).
    [TALKS]: ['# Talks to watch', '', 'On formative pruning, for the two youngest:', '', '![](https://www.youtube.com/watch?v=aqz-KE-bpKQ)', '', 'Marek has the notes from it.', ''].join('\n'),
    // A thread on the first paragraph: a comment and a reply (the demo's
    // reader is `theo`).
    'comments/Orchard notes/marek 2026-11-20 09.15.md': '![[Orchard notes#:~:text=wants%20its%20water%20shoots%20out]]\n\nI can take these out on Saturday if the ladder is back.\n',
    'comments/Orchard notes/theo 2026-11-20 09.40.md': '![[comments/Orchard notes/marek 2026-11-20 09.15#:~:text=if%20the%20ladder%20is%20back]]\n\nIt is: behind the shed.\n',
}

// ------------------------------------------------------------------------------
// The page
// ------------------------------------------------------------------------------

/** The demo's window drawn as eznote's: no page around it, as large as the
 *  viewport, square corners. And nothing that moves on its own: no caret,
 *  no transition, so two runs of a scene are the same picture.
 *  Capture-only; nothing shipped changes. */
const AS_EZNOTE = `
.dev-page { padding: 0 !important; }
.dev-header, .dev-output { display: none !important; }
.mac-window { height: 100vh !important; border-radius: 0 !important; border: 0 !important; box-shadow: none !important; }
.mac-resize { display: none !important; }
*, *::before, *::after { caret-color: transparent !important; transition: none !important; animation-duration: 0s !important; animation-delay: 0s !important; }
`

/** Fonts in, two frames for the layout, then a moment for what lands after. */
export async function settle(page, ms = 300) {
    await page.evaluate(() => document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))))
    await page.waitForTimeout(ms)
}

/** Wait until the box of `selector` (its first match) has stopped
 *  changing: a list that fills as its data arrives is shot full. */
export async function still(page, selector, ms = 150, times = 5) {
    let last = ''
    let same = 0
    for (let i = 0; i < 60 && same < times; i++) {
        const box = await page.locator(selector).first().boundingBox().catch(() => null)
        const now = box ? `${box.x},${box.y},${box.width},${box.height}` : ''
        same = now && now === last ? same + 1 : 0
        last = now
        await page.waitForTimeout(ms)
    }
}

export const launch = () => chromium.launch(process.env.CHROMIUM_BIN ? { executablePath: process.env.CHROMIUM_BIN } : {})

/**
 * A fresh context on the demo's workspace in `condition` (design, theme,
 * width), the vault written and `note` open. The design is chosen as a
 * person's would be kept: the setting `appearance.borders`, written
 * through the workspace's settings; a tree without the setting can only
 * be asked for `lines`.
 */
export async function open(browser, condition, { note = NOTE, query = '?tabs&nopeer', height = HEIGHT, screen = false } = {}) {
    const context = await browser.newContext({ viewport: { width: condition.width, height }, colorScheme: condition.theme, deviceScaleFactor: 1, locale: 'en-GB', timezoneId: 'UTC' })
    // The demo's own seeds stay out: the vault is ours.
    await context.addInitScript(() => localStorage.setItem('ezco-demo-cleared', '1'))
    // `screen`: a page with no editor at all (the host's screen, shown
    // while there is no host). No settings can be written there, so the
    // design comes as a host's does before its vault is read: from the
    // page's own first-paint copy, set before the page loads.
    if (screen) {
        await context.addInitScript((design) => localStorage.setItem('ezco-demo-borders', design), condition.design)
        const bare = await context.newPage()
        bare.on('pageerror', (e) => console.error('page error:', e.message))
        await bare.clock.setFixedTime(new Date(NOW))
        await bare.goto(`${BASE}${query}`, { waitUntil: 'domcontentloaded' })
        await bare.locator('.ezco-host-screen').first().waitFor({ timeout: 120_000 })
        await bare.addStyleTag({ content: AS_EZNOTE })
        if (((await bare.evaluate(() => document.documentElement.getAttribute('data-borders'))) ?? 'lines') !== condition.design) throw new Error('the first-paint copy did not paint the design')
        await settle(bare, 600)
        return { context, page: bare }
    }
    const page = await context.newPage()
    page.on('pageerror', (e) => console.error('page error:', e.message))
    // One moment for every run (timers still run): a comment's "4d" and a
    // version's time of day are then the same pixels tomorrow, and two
    // runs of a scene can be compared (B-same.mjs).
    await page.clock.setFixedTime(new Date(NOW))
    await page.goto(`${BASE}${query}`, { waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() => !!window.editor && !!document.querySelector('.ezco-mde-body'), null, { timeout: 120_000 })
    await page.addStyleTag({ content: AS_EZNOTE })
    for (const [file, text] of Object.entries(FILES)) {
        await page.evaluate(async ([p, t]) => {
            const fs = window.editor.storage.persistence.options.fs
            const dir = p.split('/').slice(0, -1).join('/')
            if (dir) await fs.mkdir(dir, { recursive: true }).catch(() => {})
            await fs.writeFile(p, t)
        }, [file, text])
    }
    await setDesign(page, condition.design)
    if (note) await show(page, note)
    await settle(page, 600)
    return { context, page }
}

/** Write `appearance.borders` and wait for the root to follow. */
export async function setDesign(page, design) {
    const known = await page.evaluate(async (design) => {
        const settings = window.workspace?.settings ?? window.editor.storage.settings
        await window.editor.storage.settings.ready
        if (!('borders' in (settings.get('appearance') ?? {})) && settings.get('appearance.borders') === undefined) return false
        await settings.set('appearance.borders', design)
        return true
    }, design)
    if (!known) {
        if (design !== 'lines') throw new Error('this tree has no appearance.borders: only --design lines can be shot')
        return
    }
    await page.waitForFunction((design) => (document.documentElement.getAttribute('data-borders') ?? 'lines') === design, design, { timeout: 10_000 })
}

/** Open `file` in the focused pane's shown tab and wait for its text. */
export async function show(page, file) {
    await page.evaluate((p) => (window.workspace ? window.workspace.open(p) : window.editor.storage.persistence.loadFile(p)), file)
    await page.waitForFunction((p) => window.editor?.storage.persistence?.options.filepath === p && window.editor.getText().length > 0, file, { timeout: 30_000 })
    await page.evaluate(() => window.editor.storage.testing?.whenIdle?.())
}

/** The pointer parked where it points at nothing, the note without the
 *  caret: the window as it is before anything is touched. */
export async function rest(page) {
    const size = page.viewportSize()
    await page.mouse.move(size.width - 3, size.height - 3)
    await page.evaluate(() => window.editor?.commands.blur())
    await settle(page, 200)
}

/** Where `words` stand in the note (their first occurrence in prose). */
export const rectOfWords = (page, words) =>
    page.evaluate((words) => {
        const walker = document.createTreeWalker(document.querySelector('.ezco-mde-pane-body:not([hidden]) .ezco-mde-body, .ezco-mde-body'), NodeFilter.SHOW_TEXT)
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
export async function select(page, words) {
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

/** The box around every element `selectors` match (those drawn), `pad`
 *  wider on each side, held inside the window: what a shot is cropped to. */
export async function boxAround(page, selectors, pad = 24) {
    const size = page.viewportSize()
    const box = await page.evaluate((selectors) => {
        let l = Infinity, t = Infinity, r = -Infinity, b = -Infinity
        for (const selector of selectors) {
            for (const el of document.querySelectorAll(selector)) {
                const rect = el.getBoundingClientRect()
                if (!rect.width || !rect.height) continue
                l = Math.min(l, rect.left); t = Math.min(t, rect.top); r = Math.max(r, rect.right); b = Math.max(b, rect.bottom)
            }
        }
        return Number.isFinite(l) ? { l, t, r, b } : null
    }, selectors)
    if (!box) return undefined
    const pads = typeof pad === 'number' ? { l: pad, t: pad, r: pad, b: pad } : pad
    const x = Math.max(0, Math.floor(box.l - pads.l))
    const y = Math.max(0, Math.floor(box.t - pads.t))
    return { x, y, width: Math.min(size.width, Math.ceil(box.r + pads.r)) - x, height: Math.min(size.height, Math.ceil(box.b + pads.b)) - y }
}
