// ==============================================================================
// Acceptance, second pass (mission 3, live-components): items 2 and 5a again
// ==============================================================================
//
// Written by the second acceptance pass without reading the stream's code.
// Each scenario retries one of the first pass's failures (or a later pass's)
// as a person would, two contexts over `?ws` / `?join&ws`, and records what
// each side reads into `tmp/accept2/<browser>/<name>.json`. The first pass's
// helpers (`accept-live-components.scenario.mjs`) are reused.

import fs from 'node:fs'
import path from 'node:path'
import { pasteIntoNote } from './accept-components.mjs'
import { caretWhere, clickEnd, endOfItem3, fileFence, newBlockAfterList, outlineOf, paletteRows, slash, tailOf } from './accept-live-components.scenario.mjs'
import { markdownOf, sharedPair, suggestedTextOf, suggestionBarsOf, textOf, waitFor } from './lib.mjs'

const OUT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', 'tmp', 'accept2')

function dump(t, name, data) {
    const dir = path.join(OUT, t.browser)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, `${name}.json`), JSON.stringify(data, null, 2))
}

const uid = () => Math.random().toString(36).slice(2, 6)
const norm = (md) => md.replace(/ /g, ' ').replace(/\n\s*\n/g, '\n\n').trim()
const pendingOf = (page) => page.locator('.ezco-mde-body .ezco-mde-suggestion-pending, .ezco-mde-body .is-pending').count()

/** Which element holds the focus, in words. */
const focusOf = (page) =>
    page.evaluate(() => {
        const a = document.activeElement
        return `${a?.tagName?.toLowerCase()}.${[...(a?.classList ?? [])].join('.')}${a?.getAttribute('title') ? ` "${a.getAttribute('title').slice(0, 60)}"` : ''}`
    })

/** Every visible set of controls: its box, the element drawn at its
 *  middle (what a click there would hit), and the box of the block the
 *  controls stand in. */
const controlsGeometry = (page) =>
    page.evaluate(() =>
        [...document.querySelectorAll('.ezco-mde-body .ezco-mde-suggestion-controls')].map((c) => {
            const r = c.getBoundingClientRect()
            const box = (q) => q && { x: Math.round(q.x), y: Math.round(q.y), w: Math.round(q.width), h: Math.round(q.height) }
            const hit = document.elementFromPoint(r.x + r.width / 4, r.y + r.height / 2)
            const block = c.closest('p, li, td, th, blockquote, [class*=callout], pre, div[data-suggestion]')
            // The tinted text just before the controls: where its last line ends.
            let prev = c.previousSibling
            while (prev && !(prev.textContent ?? '').trim()) prev = prev.previousSibling
            let prevEnd = null
            if (prev) {
                const range = document.createRange()
                range.selectNodeContents(prev)
                const rects = [...range.getClientRects()]
                const last = rects[rects.length - 1]
                prevEnd = last && { x: Math.round(last.right), y: Math.round(last.y), h: Math.round(last.height) }
            }
            return {
                box: box(r),
                hit: !hit ? null : c.contains(hit) ? 'the controls' : `${hit.tagName.toLowerCase()}.${[...hit.classList].join('.')}`,
                block: block ? `${block.tagName.toLowerCase()}.${[...block.classList].slice(0, 3).join('.')}` : null,
                blockBox: box(block?.getBoundingClientRect()),
                prevText: (prev?.textContent ?? '').slice(-30),
                prevEnd,
            }
        }),
    )

/** A shot of the region around the first controls (or the whole page). */
async function clip(t, page, name, { above = 140, below = 120 } = {}) {
    const file = await t.shot(page, name)
    const controls = page.locator('.ezco-mde-suggestion-controls').first()
    if (!(await controls.count())) return file
    await controls.scrollIntoViewIfNeeded().catch(() => {})
    const box = await controls.boundingBox().catch(() => null)
    if (!box) return file
    // The whole page again, now that the controls are in view.
    await page.screenshot({ path: file.replace(/\.png$/, '-view.png') })
    const vp = page.viewportSize()
    const x = Math.max(0, box.x - 600)
    const y = Math.max(0, box.y - above)
    await page.screenshot({ path: file.replace(/\.png$/, '-clip.png'), clip: { x, y, width: Math.min(800, vp.width - x), height: Math.min(above + below, vp.height - y) } })
    return file
}

/** Press every ✓ (or ×) the host shows, one at a time, by mouse. */
async function pressAll(page, which) {
    let n = 0
    for (; n < 8; n++) {
        const b = page.locator(`.ezco-mde-suggestion-controls .is-${which}`).first()
        if (!(await b.count())) break
        await b.click()
        await page.waitForTimeout(900)
    }
    return n
}

/** A visible element in the note matching `sel` (drawn, height > 0). */
const visibleCount = (page, sel) =>
    page.evaluate((s) => [...document.querySelectorAll('.ezco-mde-body ' + s)].filter((e) => e.getBoundingClientRect().height > 0).length, sel)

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

export const scenarios = []

// ------------------------------------------------------------------------------
// 1. Two fences pasted beside an existing fence, both orders: converge?
// ------------------------------------------------------------------------------

/** On `page`: a paragraph after the fence at the note's end (click at the
 *  end of the fence's code, then ↓ twice, out below it). */
async function belowLastFence(page) {
    await page.locator('.ezco-mde-body .cm-content').last().click()
    await page.waitForTimeout(250)
    await page.keyboard.press('Control+End')
    await page.keyboard.press('ArrowDown')
    await page.waitForTimeout(150)
    await page.keyboard.press('ArrowDown')
    await page.waitForTimeout(250)
}

for (const [first, second] of [['peer', 'host'], ['host', 'peer']]) {
    for (const where of ['before', 'after', 'before-same']) {
        scenarios.push({
            name: `accept2-fences-${first}-first-${where}`,
            tags: ['accept2', where === 'before-same' ? 'a2-fences-same' : 'a2-fences'],
            async run(t) {
                const { host, peer } = await sharedPair(t, 'edit')
                const sides = { host, peer }
                const a = sides[first], b = sides[second]
                const ua = uid(), ub = uid()
                t.step(`${first} pastes a ts fence after the list`)
                await newBlockAfterList(a)
                await pasteIntoNote(a, '```ts\nconst from_' + first + '_' + ua + ' = 1\n```')
                await b.waitForTimeout(2500)
                await t.shots('first-pasted')
                t.step(`${second} pastes a py fence ${where} it`)
                if (where !== 'after') await newBlockAfterList(b)
                else await belowLastFence(b)
                t.log(`${second} caret`, JSON.stringify(await caretWhere(b)))
                // The first pass's case: the same language (ts) both sides.
                if (where === 'before-same') await pasteIntoNote(b, '```ts\nconst from_' + second + '_' + ub + ' = 2\n```')
                else await pasteIntoNote(b, '```py\nprint("from_' + second + '_' + ub + '")\n```')
                await a.waitForTimeout(3000)
                await t.shots('second-pasted-3s')
                await a.waitForTimeout(8000)
                await t.shots('second-pasted-11s')
                const md = { host: await markdownOf(host), peer: await markdownOf(peer) }
                const tails = { host: await tailOf(host), peer: await tailOf(peer) }
                t.log('tails', JSON.stringify(tails))
                t.eq(norm(md.peer), norm(md.host), 'after 11 s both sides hold the same Markdown')
                for (const side of ['host', 'peer']) {
                    t.expect(tails[side].includes(`from_${first}_${ua} = 1`) && tails[side].includes(`from_${second}_${ub}`), `${side} holds both fences whole`)
                    t.expect((tails[side].match(/```/g) ?? []).length === 4, `${side} holds two fences, no more (got ${(tails[side].match(/```/g) ?? []).length / 2})`)
                }
                const drawn = { host: await visibleCount(host, '.cm-editor'), peer: await visibleCount(peer, '.cm-editor') }
                t.log('code editors drawn', JSON.stringify(drawn))
                t.step(`${first} types into its fence after the merge`)
                // The two fences are tabs of one group: its own (ts) tab first.
                await a.locator('.ezco-mde-body').getByText('ts', { exact: true }).first().click().catch(() => {})
                await a.waitForTimeout(300)
                await a.locator('.ezco-mde-body .cm-content').filter({ hasText: `from_${first}_${ua}` }).first().click().catch(() => t.expect(false, `${first} finds its fence to click`))
                await a.keyboard.press('End')
                await a.keyboard.type(' // more', { delay: 30 })
                await b.waitForTimeout(3000)
                await t.shots('typed-after')
                const md2 = { host: await markdownOf(host), peer: await markdownOf(peer) }
                t.eq(norm(md2.peer), norm(md2.host), 'after typing on: both sides the same')
                t.expect(md2.host.includes(`from_${first}_${ua} = 1 // more`), 'the typing landed in the fence on the host')
                dump(t, `fences-${first}-first-${where}`, { tails, drawn, tails2: { host: await tailOf(host), peer: await tailOf(peer) } })
            },
        })
    }
}

// ------------------------------------------------------------------------------
// 2. A suggested front-matter property: seen and accepted by keyboard
// ------------------------------------------------------------------------------

/** ↑ from the title's start into the front matter (as the first pass did). */
async function intoFrontMatter(page) {
    await clickEnd(page, page.locator('.ezco-mde-body h1').first())
    await page.keyboard.press('Home')
    await page.waitForTimeout(300)
    for (let i = 0; i < 3; i++) {
        await page.keyboard.press('ArrowUp')
        await page.waitForTimeout(400)
        if ((await caretWhere(page)).types[0] === 'frontMatter') return true
    }
    return false
}

scenarios.push({
    name: 'accept2-frontmatter',
    tags: ['accept2', 'a2-fm'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'comment')
        const u = uid()
        t.log('host fm before', JSON.stringify((await markdownOf(host)).slice(0, 120)))
        t.step('peer suggests a property')
        t.expect(await intoFrontMatter(peer), 'the peer reaches the front matter by ↑')
        await t.shot(peer, 'in-fm')
        await peer.keyboard.press('End')
        await peer.keyboard.press('Enter')
        await peer.keyboard.type(`tags: shared-${u}`, { delay: 35 })
        await peer.waitForTimeout(300)
        await t.shot(peer, 'typed')
        await peer.keyboard.press('Escape')
        await host.waitForTimeout(2500)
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
        t.log('controls', JSON.stringify(geo))
        t.expect(geo.length >= 1 && geo[0].hit === 'the controls', `the host's ✓ is on top where it is drawn (hit ${geo[0]?.hit})`)
        await clip(t, host, 'suggested', { above: 200, below: 160 })

        t.step('host reaches ✓ by keyboard')
        // A person: click the title, Home, ↑ toward the properties, then
        // ↓/Tab toward ✓; each key's focus is logged.
        await clickEnd(host, host.locator('.ezco-mde-body h1').first())
        await host.keyboard.press('Home')
        const keys = []
        let reached = false
        for (const key of ['ArrowUp', 'ArrowUp', 'End', 'ArrowDown', 'ArrowDown', 'Tab']) {
            await host.keyboard.press(key)
            await host.waitForTimeout(300)
            const f = await focusOf(host)
            const c = await caretWhere(host).catch(() => null)
            keys.push({ key, f, at: c?.types?.[0] })
            if (/is-accept/.test(f)) {
                reached = true
                break
            }
        }
        t.log('keys', JSON.stringify(keys))
        await clip(t, host, 'keys', { above: 200, below: 160 })
        t.expect(reached, `the host reaches ✓ by the keyboard (${keys.map((k) => `${k.key}→${k.f.split(' ')[0]}`).join(', ')})`)
        if (reached) {
            await host.keyboard.press('Enter')
            await host.waitForTimeout(1500)
        }
        await t.shots('after-enter')
        const md = { host: (await markdownOf(host)).slice(0, 200), peer: (await markdownOf(peer)).slice(0, 200) }
        t.log('fm after', JSON.stringify(md))
        t.expect(md.host.includes(`tags: shared-${u}`), 'accepted: the host\'s front matter holds the property')
        t.eq(norm(md.peer), norm(md.host), 'accepted: the same front matter on both sides')
        t.expect((await pendingOf(peer)) === 0, 'accepted: nothing pending on the peer')
        await t.within(host, async () => (await suggestionBarsOf(host)).length === 0, 2000, 'no controls left on the host')
        dump(t, 'frontmatter', { u, seen, geo, keys, reached, md })
    },
})

// ------------------------------------------------------------------------------
// 3. Rich content suggested: drawn as itself before ✓?
// ------------------------------------------------------------------------------

const RICH = [
    { id: 'math-inline', drawn: '.katex', make: async (p, u) => p.keyboard.type(`Area ${u} is $x^2$ here`, { delay: 35 }) },
    {
        id: 'math-block',
        drawn: '.katex-display, .katex',
        make: async (p, u) => {
            await p.keyboard.type(`Formula ${u}`, { delay: 35 })
            await p.keyboard.press('Enter')
            await slash(p, 'math')
            await p.waitForTimeout(600)
            await p.keyboard.type('E = mc^2', { delay: 35 })
            await p.keyboard.press('Escape')
        },
    },
    {
        id: 'youtube',
        drawn: 'iframe, [class*=embed], [class*=player], [class*=card]',
        make: async (p, u) => {
            await p.keyboard.type(`https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=${u.length}`, { delay: 25 })
            await p.keyboard.press('Enter')
        },
    },
    {
        id: 'ogp',
        drawn: '[class*=preview], [class*=card]',
        make: async (p) => {
            await p.keyboard.type('https://ogp.me/', { delay: 30 })
            await p.keyboard.press('Enter')
        },
    },
    {
        id: 'note-embed',
        drawn: '[class*=embed]',
        make: async (p, u) => {
            await p.keyboard.type(`Embedded ${u}`, { delay: 35 })
            await p.keyboard.press('Enter')
            await pasteIntoNote(p, '![[README.md]]')
        },
    },
]

for (const r of RICH) {
    scenarios.push({
        name: `accept2-rich-${r.id}`,
        tags: ['accept2', 'a2-rich'],
        async run(t) {
            const { host, peer } = await sharedPair(t, 'comment')
            const before = { host: await visibleCount(host, r.drawn), peer: await visibleCount(peer, r.drawn) }
            const u = uid()
            t.step(`peer suggests ${r.id}`)
            await newBlockAfterList(peer)
            await r.make(peer, u)
            // A link preview is fetched: time for it.
            await host.waitForTimeout(r.id === 'ogp' ? 8000 : 4000)
            await t.shots('suggested')
            await clip(t, host, 'suggested', { above: 360, below: 120 })
            // The suggester's caret away from what it made (a person moves on).
            await peer.locator('.ezco-mde-body h1').first().click()
            await peer.waitForTimeout(800)
            await t.shot(peer, 'suggested-caret-away')
            const sug = { host: await visibleCount(host, r.drawn), peer: await visibleCount(peer, r.drawn), drawing: await suggestedDrawing(host), peerDrawing: await suggestedDrawing(peer), bars: await suggestionBarsOf(host), geo: await controlsGeometry(host) }
            t.log('suggested', JSON.stringify(sug))
            t.expect(sug.host > before.host, `the host draws the suggested ${r.id} as itself (${r.drawn}: ${before.host} → ${sug.host})`)
            t.expect(sug.peer > before.peer, `the peer draws its own suggested ${r.id} as itself (${before.peer} → ${sug.peer})`)
            t.expect(sug.bars.length >= 1, 'the host has ✓/×')
            t.step('host accepts')
            const n = await pressAll(host, 'accept')
            await host.waitForTimeout(3000)
            await t.shots('accepted')
            const acc = { host: await visibleCount(host, r.drawn), peer: await visibleCount(peer, r.drawn), hostTail: await tailOf(host), peerTail: await tailOf(peer) }
            t.log('accepted', n, JSON.stringify(acc))
            t.expect(acc.host > before.host && acc.peer > before.peer, `accepted: both sides draw ${r.id}`)
            t.eq(norm(acc.peerTail), norm(acc.hostTail), 'accepted: the same Markdown')
            t.expect((await pendingOf(peer)) === 0, 'accepted: nothing pending on the peer')
            dump(t, `rich-${r.id}`, { u, before, sug, n, acc })
        },
    })
}

// ------------------------------------------------------------------------------
// 4. Where the pill stands: callout, a table row, a URL then Enter
// ------------------------------------------------------------------------------

const PLACES = [
    {
        id: 'callout',
        make: async (p, u) => {
            await slash(p, 'callout')
            await p.waitForTimeout(600)
            await p.keyboard.press('Enter')
            await p.waitForTimeout(400)
            await p.keyboard.type(`Callout body ${u}`, { delay: 35 })
        },
    },
    {
        id: 'table',
        make: async (p, u) => {
            await slash(p, 'table')
            await p.waitForTimeout(600)
            await p.keyboard.type(`Cell ${u}`, { delay: 35 })
        },
    },
    {
        id: 'url-enter',
        make: async (p, u) => {
            await p.keyboard.type(`https://example.org/${u}`, { delay: 30 })
            await p.keyboard.press('Enter')
        },
    },
]

for (const width of [1400, 1000]) {
    for (const theme of ['light', 'dark']) {
        scenarios.push({
            name: `accept2-pill-${theme}-${width}`,
            tags: ['accept2', 'a2-pill'],
            async run(t) {
                const { host, peer } = await sharedPair(t, 'comment')
                for (const page of [host, peer]) {
                    await page.setViewportSize({ width, height: 900 })
                    if (theme === 'dark') await page.locator('.theme-toggle button[aria-label="Dark"]').click()
                }
                await host.waitForTimeout(500)
                const record = {}
                for (const place of PLACES) {
                    const u = uid()
                    t.step(`peer suggests ${place.id}`)
                    await newBlockAfterList(peer)
                    await place.make(peer, u)
                    await host.waitForTimeout(2500)
                    await t.shots(`${place.id}-suggested`)
                    await clip(t, host, `${place.id}-pill`, { above: 260, below: 120 })
                    record[place.id] = await controlsGeometry(host)
                    t.log(place.id, JSON.stringify(record[place.id]))
                    t.expect(record[place.id].length >= 1, `${place.id}: the host has ✓/×`)
                    t.step(`host accepts ${place.id}`)
                    await pressAll(host, 'accept')
                    await host.waitForTimeout(1500)
                    await t.shots(`${place.id}-accepted`)
                }
                t.step('a row added to a table the host made')
                // The host's table is live (the host's own edits are); the
                // peer's new row is a suggestion.
                const u = uid()
                await newBlockAfterList(host)
                await slash(host, 'table')
                await host.waitForTimeout(600)
                await host.keyboard.type(`Host ${u}`, { delay: 30 })
                await peer.waitForTimeout(2000)
                const lastCell = peer.locator('.ezco-mde-body table').filter({ hasText: `Host ${u}` }).first().locator('tr').last().locator('td, th').last()
                await lastCell.click()
                await peer.waitForTimeout(250)
                await peer.keyboard.press('End')
                await peer.keyboard.press('Tab')
                await peer.waitForTimeout(300)
                await peer.keyboard.type(`Row ${u}`, { delay: 35 })
                await host.waitForTimeout(2500)
                await t.shots('row-suggested')
                await clip(t, host, 'row-pill', { above: 260, below: 120 })
                record.row = await controlsGeometry(host)
                record.rowMd = { host: await tailOf(host), peer: await tailOf(peer) }
                t.log('row', JSON.stringify(record.row))
                t.expect(record.row.length >= 1, 'row: the host has ✓/×')
                await pressAll(host, 'accept')
                await host.waitForTimeout(1500)
                await t.shots('row-accepted')
                const fin = { host: await tailOf(host), peer: await tailOf(peer) }
                t.eq(norm(fin.peer), norm(fin.host), 'after all accepted: the same Markdown')
                record.fin = fin
                dump(t, `pill-${theme}-${width}`, record)
            },
        })
    }
}

// ------------------------------------------------------------------------------
// 5. Enter inside one's own suggestion, then a word: a new item on the host
// ------------------------------------------------------------------------------

for (const variant of ['end', 'middle']) {
    scenarios.push({
        name: `accept2-enter-in-suggestion-${variant}`,
        tags: ['accept2', 'a2-enter'],
        async run(t) {
            const { host, peer } = await sharedPair(t, 'comment')
            const u = uid()
            t.step('peer adds item 4 after item 3')
            await endOfItem3(peer)
            await peer.waitForTimeout(300)
            await peer.keyboard.press('Enter')
            await peer.keyboard.type(`Fourth item here ${u}`, { delay: 30 })
            await host.waitForTimeout(1500)
            await t.shots('fourth')
            t.step(`peer presses Enter at the ${variant} of its own suggestion and types a word`)
            if (variant === 'middle') {
                // Back over " here <u>" to stand after "Fourth item".
                for (let i = 0; i < ` here ${u}`.length; i++) await peer.keyboard.press('ArrowLeft')
            }
            await peer.waitForTimeout(200)
            await peer.keyboard.press('Enter')
            await peer.keyboard.type(`Fifth${u}`, { delay: 40 })
            await host.waitForTimeout(3000)
            await t.shots('enter-word')
            await clip(t, host, 'enter-word', { above: 220, below: 120 })
            const items = (page) => page.evaluate(() => [...document.querySelectorAll('.ezco-mde-body ol > li')].map((li) => ({ text: li.innerText.replace(/[✓×]/g, '').trim().slice(0, 60), strong: [...li.querySelectorAll('strong')].map((s) => s.textContent) })))
            const sug = { host: await items(host), peer: await items(peer), hostMd: await tailOf(host), bars: await suggestionBarsOf(host), suggested: await suggestedTextOf(host) }
            t.log('suggested', JSON.stringify(sug))
            t.eq(sug.host.length, 5, 'the host draws five items')
            t.eq(sug.peer.length, 5, 'the peer draws five items')
            const fifthOnHost = sug.host.find((i) => i.text.includes(`Fifth${u}`))
            t.expect(fifthOnHost && fifthOnHost.text.startsWith(`Fifth${u}`) && !fifthOnHost.strong.some((s) => s.includes('Fifth')), `the host draws "Fifth${u}" as an item of its own, not bold (${JSON.stringify(fifthOnHost)})`)
            t.step('host accepts')
            await pressAll(host, 'accept')
            await host.waitForTimeout(2000)
            await t.shots('accepted')
            const acc = { host: await tailOf(host), peer: await tailOf(peer), hostItems: await items(host), peerItems: await items(peer) }
            t.log('accepted', JSON.stringify(acc))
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

// ------------------------------------------------------------------------------
// 6. Hidden and outside fence names by a Can edit peer
// ------------------------------------------------------------------------------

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

for (const [label, target] of [['settings', '.settings/global.yaml'], ['escape', '../x.md']]) {
    scenarios.push({
        name: `accept2-hostile-${label}`,
        tags: ['accept2', 'a2-hostile'],
        async run(t) {
            const { host, peer } = await sharedPair(t, 'edit')
            // Long enough not to turn up by chance: the search reads every
            // file of the host's storage, binary signatures and changes and
            // older sessions' version records included (four characters
            // matched 28 of them in Firefox's kept profile).
            const tag = uid() + uid() + uid()
            const re = target.replace(/^(\.\.\/)+/, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$'
            const before = await opfsFind(host, re)
            t.step(`peer names a fence ${target}`)
            await newBlockAfterList(peer)
            await fileFence(t, peer, target, `marker: hostile ${tag}`)
            await host.waitForTimeout(4000)
            await t.shots('named')
            const after = await opfsFind(host, re)
            const any = await opfsFind(host, '.')
            const written = any.filter((f) => f.text.includes(tag))
            t.expect(written.length === 0, `nothing holding the peer's text is written in the host's storage (found ${JSON.stringify(written.map((f) => f.path))})`)
            const told = await host.evaluate(() => {
                const fences = [...document.querySelectorAll('.ezco-mde-body .cm-editor')]
                const last = fences[fences.length - 1]
                const group = last?.closest('[class*=fence], [class*=code], pre, div')?.parentElement
                const words = (group?.innerText ?? '').slice(0, 400)
                const titled = [...(group?.querySelectorAll('[title]') ?? [])].map((e) => e.getAttribute('title')).filter(Boolean).slice(0, 10)
                const visibleNotice = [...document.querySelectorAll('.ezco-mde-body *')].filter((e) => e.childElementCount === 0 && /not written|refus|outside|hidden|not saved|cannot|can't|won't/i.test(e.textContent ?? '') && e.getBoundingClientRect().height > 0).map((e) => `${e.className}: ${e.textContent.trim().slice(0, 120)}`)
                const toasts = [...document.querySelectorAll('[role=status], [role=alert], [class*=toast], [class*=notice]')].filter((e) => e.getBoundingClientRect().height > 0).map((e) => e.textContent.trim().slice(0, 120))
                return { words, titled, visibleNotice, toasts }
            })
            t.log('host told', JSON.stringify(told))
            await clip(t, host, 'host-fence')
            t.expect(told.visibleNotice.length > 0 || told.toasts.some((s) => s) || told.titled.some((s) => /not written|refus|outside|hidden/i.test(s)), 'the host is told the file was not written')
            const peerTold = await peer.evaluate(() => [...document.querySelectorAll('.ezco-mde-body *')].filter((e) => e.childElementCount === 0 && /not written|refus|outside|hidden|not saved|cannot/i.test(e.textContent ?? '') && e.getBoundingClientRect().height > 0).map((e) => e.textContent.trim().slice(0, 120)))
            t.log('peer told', JSON.stringify(peerTold))
            const rows = await paletteRows(host, target.split('/').pop())
            await t.shot(host, 'palette')
            await host.keyboard.press('Escape')
            dump(t, `hostile-${label}`, { target, tag, before, after, written, told, peerTold, rows: rows.slice(0, 8), hostTail: await tailOf(host), peerTail: await tailOf(peer) })
        },
    })
}

// ------------------------------------------------------------------------------
// 7. Item 2 by eye and keys where suggested words wrap (1400, both engines)
// ------------------------------------------------------------------------------

for (const width of [1400, 1000]) {
    scenarios.push({
        name: `accept2-controls-wrap-${width}`,
        tags: ['accept2', 'a2-wrap'],
        async run(t) {
            const { host, peer } = await sharedPair(t, 'comment')
            for (const page of [host, peer]) await page.setViewportSize({ width, height: 900 })
            await host.waitForTimeout(500)
            const item2 = (page) => page.locator('.ezco-mde-body ol > li').nth(1).locator('p').first()
            t.step('peer suggests a long tail at the end of item 2 (it wraps)')
            await clickEnd(peer, item2(peer))
            await peer.keyboard.type(' plus a suggested tail that is long enough to wrap onto the next line here', { delay: 20 })
            await host.waitForTimeout(2500)
            await t.shots('wrapped')
            await clip(t, host, 'wrapped')
            const geo = await controlsGeometry(host)
            t.log('geo', JSON.stringify(geo))
            t.step('host: click the start of item 2, then keys toward ✓')
            // The start of the item's first line (not its wrapped end, which
            // the suite's click finds unreliably at a wrap).
            const box = await item2(host).boundingBox()
            await host.mouse.click(box.x + 3, box.y + 8)
            await host.waitForTimeout(300)
            const keys = []
            let reached = false
            for (const key of ['End', 'ArrowDown', 'End', 'ArrowDown', 'ArrowDown']) {
                await host.keyboard.press(key)
                await host.waitForTimeout(250)
                const f = await focusOf(host)
                keys.push({ key, f: f.split(' ')[0], caret: (await caretWhere(host).catch(() => ({}))).text })
                if (/is-accept/.test(f)) {
                    reached = true
                    break
                }
            }
            t.log('keys', JSON.stringify(keys))
            await clip(t, host, 'keys')
            t.expect(reached, `the host reaches ✓ by keys from the item's start (${keys.map((k) => `${k.key}→${k.f}`).join(', ')})`)
            if (reached) {
                await host.keyboard.press('ArrowRight')
                const right = await focusOf(host)
                t.expect(/is-reject/.test(right), `→ reaches × (${right})`)
                await clip(t, host, 'reject-focused')
                await host.keyboard.press('ArrowLeft')
                await host.keyboard.press('Escape')
                await host.waitForTimeout(200)
                t.expect(/ProseMirror/.test(await focusOf(host)), 'Esc returns to the note')
            }
            t.step('host: × by mouse at its drawn place')
            const rej = await host.locator('.ezco-mde-suggestion-controls .is-reject').first().boundingBox()
            await host.mouse.click(rej.x + rej.width / 2, rej.y + rej.height / 2)
            await host.waitForTimeout(1500)
            await t.shots('rejected-by-mouse')
            t.expect(!(await textOf(host)).includes('long enough to wrap'), 'rejected: the tail is gone on the host')
            await t.within(peer, async () => !(await textOf(peer)).includes('long enough to wrap'), 4000, 'rejected: gone on the peer')
            t.step('peer suggests again; host ✓ by keys')
            await clickEnd(peer, item2(peer))
            await peer.keyboard.type(' a second tail, long enough again to wrap onto the following line too', { delay: 20 })
            await host.waitForTimeout(2500)
            const box2 = await item2(host).boundingBox()
            await host.mouse.click(box2.x + 3, box2.y + 8)
            await host.waitForTimeout(300)
            let ok = false
            const keys2 = []
            for (const key of ['End', 'ArrowDown', 'End', 'ArrowDown', 'ArrowDown']) {
                await host.keyboard.press(key)
                await host.waitForTimeout(250)
                const f = await focusOf(host)
                keys2.push(`${key}→${f.split(' ')[0]}`)
                if (/is-accept/.test(f)) {
                    ok = true
                    break
                }
            }
            t.log('keys2', JSON.stringify(keys2))
            if (ok) await host.keyboard.press('Enter')
            await host.waitForTimeout(1500)
            await t.shots('accepted-by-key')
            t.expect(ok && (await textOf(host)).includes('a second tail') && (await suggestionBarsOf(host)).length === 0, 'accepted by Enter on ✓')
            await t.within(peer, async () => (await pendingOf(peer)) === 0, 4000, 'accepted: nothing pending on the peer')
            dump(t, `wrap-${width}`, { geo, keys, keys2, hostMd: (await markdownOf(host)).slice(-400), peerMd: (await markdownOf(peer)).slice(-400) })
        },
    })
}

// ------------------------------------------------------------------------------
// 7b. The wrapped case, key by key: where the caret is after each key
// ------------------------------------------------------------------------------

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
        name: `accept2-wrap-probe-${width}`,
        tags: ['accept2', 'a2-wrap-probe'],
        async run(t) {
            const { host, peer } = await sharedPair(t, 'comment')
            for (const page of [host, peer]) await page.setViewportSize({ width, height: 900 })
            await host.waitForTimeout(500)
            const item2 = (page) => page.locator('.ezco-mde-body ol > li').nth(1).locator('p').first()
            await clickEnd(peer, item2(peer))
            await peer.keyboard.type(' plus a suggested tail that is long enough to wrap onto the next line here', { delay: 20 })
            await host.waitForTimeout(2500)
            const trail = []
            const tryKeys = async (label, start, keys) => {
                await start()
                await host.waitForTimeout(300)
                const row = { label, start: await caretVsItem2(host), keys: [] }
                for (const key of keys) {
                    await host.keyboard.press(key)
                    await host.waitForTimeout(250)
                    const c = await caretVsItem2(host)
                    row.keys.push(`${key}→${c.focus === '✓' || c.focus === '×' ? c.focus : c.head - c.paraEnd}`)
                    if (c.focus === '✓') break
                }
                await clip(t, host, label)
                if (/✓/.test(row.keys.join())) await host.keyboard.press('Escape')
                trail.push(row)
                t.log(label, JSON.stringify(row))
            }
            const box = async () => item2(host).boundingBox()
            // 1. The item's first line, then End and ↓ one at a time.
            await tryKeys('start-then-down', async () => { const b = await box(); await host.mouse.click(b.x + 3, b.y + 8) }, ['End', 'ArrowDown', 'ArrowDown', 'ArrowDown'])
            // 2. A click just left of ✓ (after the suggested text's last word), then ↓.
            await tryKeys('beside-check', async () => { const c = await host.locator('.ezco-mde-suggestion-controls').first().boundingBox(); await host.mouse.click(c.x - 4, c.y + c.height / 2) }, ['ArrowDown'])
            // 3. Same, End first.
            await tryKeys('beside-check-end', async () => { const c = await host.locator('.ezco-mde-suggestion-controls').first().boundingBox(); await host.mouse.click(c.x - 4, c.y + c.height / 2) }, ['End', 'ArrowDown'])
            // 4. From item 3's start, ↑.
            await tryKeys('from-item3-up', async () => { const b = await host.locator('.ezco-mde-body ol > li').nth(2).locator('p').first().boundingBox(); await host.mouse.click(b.x + 3, b.y + 8) }, ['Home', 'ArrowUp', 'ArrowUp'])
            // 4b. The middle of the last line (the suggested words), End, ↓.
            await tryKeys('last-line-mid-end', async () => { const c = await host.locator('.ezco-mde-suggestion-controls').first().boundingBox(); await host.mouse.click(c.x - 200, c.y + c.height / 2) }, ['End', 'ArrowDown', 'ArrowDown'])
            // 4c. The same without End: ↓ alone. (A press on the drawn words
            // puts the caret at their insertion point, the paragraph's end,
            // so → from there goes on to item 3; → then ↓ from the item's
            // own words is 7c's own-right-down.)
            await tryKeys('last-line-mid-down', async () => { const c = await host.locator('.ezco-mde-suggestion-controls').first().boundingBox(); await host.mouse.click(c.x - 30, c.y + c.height / 2) }, ['ArrowDown'])
            // 5. Tab from beside ✓.
            await tryKeys('beside-check-tab', async () => { const c = await host.locator('.ezco-mde-suggestion-controls').first().boundingBox(); await host.mouse.click(c.x - 4, c.y + c.height / 2) }, ['Tab'])
            t.expect(trail.filter((r) => !/tab/.test(r.label)).every((r) => r.keys.some((k) => k.includes('✓'))), 'every way (but Tab, the list\'s indent) reaches ✓')
            dump(t, `wrap-probe-${width}`, trail)
        },
    })
}

// ------------------------------------------------------------------------------
// 7c. Clean single tries on the wrapped last line, a fresh pair each
// ------------------------------------------------------------------------------

/** The middle of the suggested words' last line on screen. */
// The suggested words on the host are drawn, not the note's own text: a
// click on them places no caret. So the person clicks the item's own last
// words ("paste, Enter."), just before the suggestion.
const suggestedLastLineMid = (page) =>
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
    for (const [label, keys] of [['own-end-down', ['End', 'ArrowDown']], ['own-down', ['ArrowDown']], ['own-right-down', ['ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowDown']]]) {
        scenarios.push({
            name: `accept2-wrap-one-${label}-${width}`,
            tags: ['accept2', 'a2-wrap-one'],
            async run(t) {
                const { host, peer } = await sharedPair(t, 'comment')
                for (const page of [host, peer]) await page.setViewportSize({ width, height: 900 })
                await host.waitForTimeout(500)
                const item2 = (page) => page.locator('.ezco-mde-body ol > li').nth(1).locator('p').first()
                await clickEnd(peer, item2(peer))
                await peer.keyboard.type(' plus a suggested tail that is long enough to wrap onto the next line here', { delay: 20 })
                await host.waitForTimeout(2500)
                const at = await suggestedLastLineMid(host)
                await host.mouse.click(at.x, at.y)
                await host.waitForTimeout(300)
                const start = await caretVsItem2(host)
                const out = []
                for (const key of keys) {
                    await host.keyboard.press(key)
                    await host.waitForTimeout(300)
                    const c = await caretVsItem2(host)
                    out.push(`${key}→${c.focus === '✓' || c.focus === '×' ? c.focus : c.head - c.paraEnd}`)
                }
                t.log('start', start.head - start.paraEnd, 'keys', out.join(', '))
                await clip(t, host, 'after-keys')
                t.expect(out[out.length - 1].endsWith('✓'), `${keys.join(', ')} from the item's own last words reaches ✓ (${out.join(', ')}; start ${start.head - start.paraEnd})`)
                dump(t, `wrap-one-${label}-${width}`, { start: start.head - start.paraEnd, out })
            },
        })
    }
}
