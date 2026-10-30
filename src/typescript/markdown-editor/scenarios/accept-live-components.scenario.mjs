// ==============================================================================
// Acceptance (mission 3, live-components): the maintainer's items 2 and 5a
// ==============================================================================
//
// Written by the acceptance pass without reading the stream's code: each
// scenario does what the maintainer would do with two browsers and records
// what each side shows (screenshots, the Markdown, the drawn suggestion
// controls) into `tmp/accept/<browser>/<name>.json` for the record.

import fs from 'node:fs'
import path from 'node:path'
import { components, pasteIntoNote } from './accept-components.mjs'
import { openPalette, sharedPair, markdownOf, textOf, suggestionBarsOf, suggestedTextOf, waitFor, typeAt } from './lib.mjs'

const OUT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', 'tmp', 'accept')

/** Save what the pages read for the record. */
export function dump(t, name, data) {
    const dir = path.join(OUT, t.browser)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, `${name}.json`), JSON.stringify(data, null, 2))
}

/** The note's blocks as an outline (tags and classes, a little text), to
 *  read what each side draws without knowing the editor's insides. */
export const outlineOf = (page) =>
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
export const caretWhere = (page) =>
    page.evaluate(() => {
        const $h = window.editor.state.selection.$head
        const types = []
        for (let d = $h.depth; d >= 0; d--) types.push($h.node(d).type.name)
        return { pos: $h.pos, types, text: $h.parent.textContent.slice(-30) }
    })

/** Click at the end of the list's third item, as the maintainer did. */
export async function endOfItem3(page) {
    await clickEnd(page, page.locator('.ezco-mde-body ol > li').nth(2).locator('p').last())
}

/** typeAt with nothing typed, retried: the note redraws as the share
 *  settles, detaching what was found a moment before. */
export async function clickEnd(page, locator) {
    await page.waitForTimeout(800)
    for (let i = 0; ; i++) {
        try {
            return await typeAt(page, locator, '')
        } catch (error) {
            if (i > 4) throw error
            await page.waitForTimeout(500)
        }
    }
}

/** On `page`: a new paragraph after the shared note's list (End of item
 *  3, Enter, Enter on the empty item leaves the list). */
export async function newBlockAfterList(page) {
    await endOfItem3(page)
    await page.waitForTimeout(200)
    await page.keyboard.press('Enter')
    await page.keyboard.press('Enter')
}

/** The slash command `name`, then Enter. */
export async function slash(page, name) {
    await page.keyboard.type('/' + name, { delay: 40 })
    await page.waitForTimeout(400)
    await page.keyboard.press('Enter')
}

/** A file-named fence by /code: the field takes the name, Enter, then the
 *  text typed into the code. */
export async function fileFence(t, page, name, text) {
    await slash(page, 'code')
    await page.waitForTimeout(500)
    await t.shot(page, 'code-made')
    t.log('focus after /code', await page.evaluate(() => `${document.activeElement?.tagName}.${document.activeElement?.className}`))
    await page.keyboard.type(name, { delay: 40 })
    await page.waitForTimeout(400)
    await t.shot(page, 'named')
    await page.keyboard.press('Enter')
    await page.waitForTimeout(500)
    t.log('focus after name', await page.evaluate(() => `${document.activeElement?.tagName}.${document.activeElement?.className}`))
    // Enter on "Create new file" names the fence but leaves the focus in
    // the field (its dropdown opens again as one types): a person clicks
    // into the code.
    await page.locator('.ezco-mde-body .cm-content').last().click()
    await page.waitForTimeout(200)
    t.log('focus after click', await page.evaluate(() => `${document.activeElement?.tagName}.${document.activeElement?.className}`))
    await page.keyboard.type(text, { delay: 30 })
}

/** The vault's files as the host's palette lists them. */
export async function paletteRows(page, query) {
    const field = page.locator('.mac-titlebar .cm-toolbar-input').first()
    await field.click()
    await page.keyboard.press('Control+KeyA')
    await page.keyboard.type(query, { delay: 15 })
    await page.waitForTimeout(700)
    const rows = await page.evaluate(() => [...document.querySelectorAll('.cm-search-result-label')].map((r) => r.textContent))
    return rows
}

/** Open `name` in the host by the title bar and read what it shows (the
 *  code editor's text for a code file, the note's Markdown otherwise). */
export async function openAndRead(t, page, name, label) {
    await page.keyboard.press('Escape')
    const field = page.locator('.mac-titlebar .cm-toolbar-input').first()
    await field.click()
    await page.keyboard.press('Control+KeyA')
    await page.keyboard.type(name, { delay: 15 })
    await page.waitForTimeout(800)
    const rows = await page.evaluate(() => [...document.querySelectorAll('.cm-search-result-label')].map((r) => r.textContent))
    await t.shot(page, `${label}-search`)
    await page.keyboard.press('Enter')
    await page.waitForTimeout(1500)
    await t.shot(page, `${label}-open`)
    const shown = await page.evaluate(() => ({ title: document.querySelector('.mac-titlebar .cm-toolbar-input')?.value, code: [...document.querySelectorAll('.cm-content')].map((c) => c.innerText).join('\n---\n').slice(0, 600), md: window.editor?.storage?.markdown?.getMarkdown?.().slice(0, 600) }))
    return { rows, shown }
}

/** The note's Markdown after the shared list (what the scenario added). */
export const tailOf = async (page) => {
    const md = await markdownOf(page)
    const i = md.indexOf("tints each writer's text.")
    return i < 0 ? md : md.slice(i + "tints each writer's text.".length).replace(/^\n+/, '')
}

export const scenarios = [
    {
        name: 'accept-probe2',
        tags: ['probe2'],
        async run(t) {
            const host = await t.host()
            await clickEnd(host, host.locator('.ezco-mde-body h1').first())
            await host.keyboard.press('Home')
            await host.keyboard.press('ArrowUp')
            await host.waitForTimeout(400)
            t.log('after up', JSON.stringify(await caretWhere(host)), await focusOf(host))
            await t.shot(host, 'up')
            await host.keyboard.press('End')
            t.log('after End', JSON.stringify(await caretWhere(host)))
            await host.keyboard.press('Enter')
            await host.waitForTimeout(200)
            t.log('after Enter', JSON.stringify(await caretWhere(host)))
            await t.shot(host, 'enter')
            await host.keyboard.type('tags: x', { delay: 30 })
            t.log('md', JSON.stringify((await markdownOf(host)).slice(0, 80)))
            await openPalette(host)
            await host.keyboard.type('propert', { delay: 30 })
            await host.waitForTimeout(500)
            t.log('rows', JSON.stringify(await host.evaluate(() => [...document.querySelectorAll('.cm-search-result-label')].map((e) => e.textContent))))
            await host.keyboard.press('Escape')
        },
    },
    ...components.map((c) => ({
        name: `accept-probe-c-${c.id}`,
        tags: ['probe'],
        async run(t) {
            const host = await t.host()
            await newBlockAfterList(host)
            const u = Math.random().toString(36).slice(2, 6)
            await c.make(host, u)
            await host.waitForTimeout(800)
            await t.shot(host, 'made')
            const tail = await tailOf(host)
            t.log('TAIL', JSON.stringify(tail))
            t.expect(c.md.test(tail), `the Markdown holds ${c.md}`)
            if (c.known) t.log(`not drawn as ${c.sel}: ${c.known}`)
            else t.expect(await host.locator('.ezco-mde-body').locator(c.sel).count() > 0, `the note draws ${c.sel}`)
        },
    })),
    ...[
        ['src/App.tsx', 0, 'keep'],
        ['src/App.tsx', 1, 'theirs'],
        ['example.ts', 1, 'theirs'],
        ['README.md', 0, 'keep'],
    ].map(([existing, choice, how]) => ({
        name: `accept-file-exists-${existing.replace(/\W+/g, '_')}-${how}`,
        tags: ['accept', 'a5', 'exists'],
        async run(t) {
            const { host, peer } = await sharedPair(t, 'comment')
            const marker = `overwritten_${Math.random().toString(36).slice(2, 6)}`
            t.step(`peer makes a fence named ${existing}`)
            await newBlockAfterList(peer)
            await fileFence(t, peer, existing, `export const ${marker} = true`)
            await host.waitForTimeout(2500)
            await t.shots('suggested')
            const tag = await host.evaluate(() => document.querySelector('.ezco-mde-suggestion-fence-tag')?.textContent ?? null)
            t.expect(/exists/.test(tag ?? ''), `the host's card says the name exists (got ${tag})`)
            t.step('host accepts')
            await host.locator('.ezco-mde-suggestion-controls .is-accept').first().click()
            await host.waitForTimeout(1000)
            await t.shots('accept-pressed')
            const menu = await host.evaluate(() => [...document.querySelectorAll('.ezco-mde-suggestion-file-menu')].filter((e) => e.getBoundingClientRect().height > 0).map((e) => e.innerText))
            t.log('menu', JSON.stringify(menu))
            t.expect(menu.length === 1, 'the host is asked which to keep')
            for (let i = 0; i < choice; i++) await host.keyboard.press('ArrowDown')
            await host.keyboard.press('Enter')
            await host.waitForTimeout(2000)
            await t.shots(`chosen-${how}`)
            const after = { hostMd: (await markdownOf(host)).slice(-300), peerMd: (await markdownOf(peer)).slice(-300), hostOutline: (await outlineOf(host)).slice(-800) }
            const original = await openAndRead(t, host, existing, 'original')
            t.expect(!JSON.stringify(original.shown).includes(marker), `${existing} in the host's vault does not hold the peer's text`)
            let conflict = null
            if (how === 'theirs') {
                // The copy the fence now names (a persistent Firefox profile
                // keeps earlier runs' copies: opening the first search hit
                // read one of those).
                const stem = existing.replace(/\.[^.]+$/, '')
                // Read from the note as it was before the original was opened.
                const named = new RegExp('```(' + stem.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&') + ' \\(conflict [^)]+\\)[^\\n]*)').exec(after.hostMd)?.[1]
                t.log('the fence names', named)
                conflict = await openAndRead(t, host, named ?? `${stem.split('/').pop()} (conflict`, 'conflict')
                t.expect(JSON.stringify(conflict.shown).includes(marker), 'the conflict copy holds the peer\'s text')
            }
            dump(t, `exists-${existing.replace(/\W+/g, '_')}-${how}`, { menu, tag, after, original, conflict, marker })
        },
    })),
    {
        name: 'accept-probe-fence-host',
        tags: ['probe'],
        async run(t) {
            const host = await t.host()
            await newBlockAfterList(host)
            await fileFence(t, host, 'probe-host.ts', 'export const a = 1')
            await host.waitForTimeout(800)
            await t.shot(host, 'typed')
            t.log('md', JSON.stringify((await markdownOf(host)).slice(-120)))
        },
    },
    {
        name: 'accept-file-suggested',
        tags: ['accept', 'a5'],
        async run(t) {
            const { host, peer } = await sharedPair(t, 'comment')
            t.step('peer makes a file-named fence')
            await newBlockAfterList(peer)
            const name = `proposed-${Math.random().toString(36).slice(2, 6)}.ts`
            t.log('name', name)
            await fileFence(t, peer, name, 'export const proposed = 42')
            await host.waitForTimeout(2500)
            await t.shots('suggested')
            dump(t, 'file-suggested', { name, hostMd: await markdownOf(host), peerMd: await markdownOf(peer), hostOutline: await outlineOf(host), peerOutline: await outlineOf(peer), bars: await suggestionBarsOf(host) })
            t.step('host accepts')
            await host.locator('.ezco-mde-suggestion-controls .is-accept').first().click()
            await host.waitForTimeout(2000)
            await t.shots('accepted')
            const rows = await paletteRows(host, name)
            await t.shot(host, 'palette')
            await host.keyboard.press('Escape')
            dump(t, 'file-accepted', { name, rows, hostMd: await markdownOf(host), peerMd: await markdownOf(peer), hostOutline: await outlineOf(host) })
        },
    },
    {
        name: 'accept-list-items-suggested',
        tags: ['accept', 'a5'],
        async run(t) {
            const { host, peer } = await sharedPair(t, 'comment')
            t.step('peer adds items 4 and 5 after item 3')
            await endOfItem3(peer)
            await peer.waitForTimeout(300)
            t.log('caret after click', JSON.stringify(await caretWhere(peer)))
            await t.shot(peer, 'clicked')
            await peer.keyboard.press('Enter')
            t.log('caret after Enter', JSON.stringify(await caretWhere(peer)))
            await t.shot(peer, 'enter')
            await peer.keyboard.type('Fourth item from the peer', { delay: 25 })
            await peer.keyboard.press('Enter')
            await peer.keyboard.type('Fifth item from the peer', { delay: 25 })
            await host.waitForTimeout(2500)
            await t.shots('suggested')
            dump(t, 'list-suggested', { hostMd: await markdownOf(host), peerMd: await markdownOf(peer), hostOutline: await outlineOf(host), peerOutline: await outlineOf(peer), bars: await suggestionBarsOf(host), suggested: await suggestedTextOf(host) })
            t.step('host accepts')
            const ok = host.locator('.ezco-mde-suggestion-controls .is-accept').first()
            await ok.click()
            await host.waitForTimeout(2000)
            await t.shots('accepted')
            dump(t, 'list-accepted', { hostMd: await markdownOf(host), peerMd: await markdownOf(peer), hostOutline: await outlineOf(host) })
        },
    },
]

// ------------------------------------------------------------------------------
// Item 2: the suggestion controls
// ------------------------------------------------------------------------------

/** Which element holds the focus, in words. */
const focusOf = (page) =>
    page.evaluate(() => {
        const a = document.activeElement
        return `${a?.tagName?.toLowerCase()}.${[...(a?.classList ?? [])].join('.')}${a?.getAttribute('title') ? ` "${a.getAttribute('title')}"` : ''}`
    })

/** A clip around the suggestion controls (and the text before them). */
async function clipShot(t, page, name) {
    const box = await page.locator('.ezco-mde-suggestion-controls').first().boundingBox().catch(() => null)
    if (!box) return t.shot(page, name)
    const file = await t.shot(page, name)
    const clipFile = file.replace(/\.png$/, '-clip.png')
    const x = Math.max(0, box.x - 420), y = Math.max(0, box.y - 90)
    await page.screenshot({ path: clipFile, clip: { x, y, width: Math.min(700, 1400 - x), height: 200 } })
    return clipFile
}

for (const width of [1400, 1000]) {
    for (const theme of ['light', 'dark']) {
        scenarios.push({
            name: `accept-controls-${theme}-${width}`,
            tags: ['accept', 'a2'],
            async run(t) {
                const { host, peer } = await sharedPair(t, 'comment')
                for (const page of [host, peer]) {
                    await page.setViewportSize({ width, height: 900 })
                    if (theme === 'dark') await page.locator('.theme-toggle button[aria-label="Dark"]').click()
                }
                await host.waitForTimeout(500)
                const item2 = (page) => page.locator('.ezco-mde-body ol > li').nth(1).locator('p').first()
                t.step('peer suggests words at the end of item 2')
                await clickEnd(peer, item2(peer))
                await peer.keyboard.type(' plus a suggested tail', { delay: 30 })
                await host.waitForTimeout(2500)
                await t.shots('one-suggestion')
                await clipShot(t, host, 'one-suggestion')
                const bars = await suggestionBarsOf(host)
                t.eq(bars.length, 1, 'one set of controls')
                const geo = await host.evaluate(() => {
                    const c = document.querySelector('.ezco-mde-suggestion-controls')
                    const r = c?.getBoundingClientRect()
                    const body = document.querySelector('.ezco-mde-body').getBoundingClientRect()
                    const bs = [...(c?.querySelectorAll('button') ?? [])].map((b) => { const q = b.getBoundingClientRect(); return { w: q.width, h: q.height } })
                    return { r: r && { x: r.x, y: r.y, w: r.width, h: r.height }, bodyRight: body.right, buttons: bs }
                })
                t.log('geometry', JSON.stringify(geo))
                t.expect(geo.r && geo.r.x + geo.r.w <= geo.bodyRight + 40, 'the controls stay within the note')

                t.step('host reaches ✓ by ↓ from the paragraph end')
                await clickEnd(host, item2(host))
                await host.waitForTimeout(300)
                await host.keyboard.press('End')
                await host.waitForTimeout(200)
                await host.keyboard.press('ArrowDown')
                await host.waitForTimeout(200)
                await host.waitForTimeout(300)
                const f1 = await focusOf(host)
                t.log('focus after ↓', f1)
                await clipShot(t, host, 'down')
                t.expect(/is-accept/.test(f1), `↓ from the paragraph's end reaches ✓ (got ${f1})`)
                await host.keyboard.press('ArrowRight')
                const f2 = await focusOf(host)
                t.log('focus after →', f2)
                await clipShot(t, host, 'right')
                t.expect(/is-reject/.test(f2), `→ moves to × (got ${f2})`)
                await host.keyboard.press('ArrowLeft')
                const f3 = await focusOf(host)
                t.expect(/is-accept/.test(f3), `← moves back to ✓ (got ${f3})`)
                await host.keyboard.press('Escape')
                await host.waitForTimeout(200)
                const f4 = await focusOf(host)
                const caret = await caretWhere(host)
                t.log('focus after Esc', f4, JSON.stringify(caret))
                t.expect(/ProseMirror/.test(f4), `Esc goes back to the note (got ${f4})`)
                await clipShot(t, host, 'escaped')

                t.step('host accepts by keyboard (↓, Enter)')
                await clickEnd(host, item2(host))
                await host.waitForTimeout(300)
                await host.keyboard.press('End')
                await host.waitForTimeout(200)
                await host.keyboard.press('ArrowDown')
                await host.waitForTimeout(200)
                await host.keyboard.press('Enter')
                await host.waitForTimeout(1500)
                await t.shots('accepted-by-key')
                t.expect((await textOf(host)).includes('plus a suggested tail') && (await suggestionBarsOf(host)).length === 0, 'accepted: the text stays, no controls')
                await t.within(peer, async () => (await peer.locator('.ezco-mde-suggestion-pending').count()) === 0, 4000, 'the peer sees it accepted (no pending marks)')
                await t.shots('accepted-peer')

                t.step('two suggestions on one line')
                await clickEnd(peer, peer.locator('.ezco-mde-body ol > li').nth(0).locator('p').first())
                await peer.keyboard.type(' first-tail', { delay: 30 })
                await peer.waitForTimeout(2000)
                // Into the middle of the same paragraph: after "Share it".
                const strong = peer.locator('.ezco-mde-body ol > li').nth(0).locator('strong').first()
                const sb = await strong.boundingBox()
                await peer.mouse.click(sb.x + sb.width - 1, sb.y + sb.height / 2)
                await peer.keyboard.type(' second-mid', { delay: 30 })
                await host.waitForTimeout(2500)
                await t.shots('two-on-one-line')
                await clipShot(t, host, 'two-on-one-line')
                const two = await suggestionBarsOf(host)
                t.log('bars', JSON.stringify(two))
                t.expect(two.length === 2, `two suggestions, two sets of controls (got ${two.length})`)
                t.step('host rejects the first by mouse')
                await host.locator('.ezco-mde-suggestion-controls .is-reject').first().click()
                await host.waitForTimeout(1500)
                await t.shots('one-rejected')
                const left = await suggestedTextOf(host)
                t.log('left suggested', left)
                await host.locator('.ezco-mde-suggestion-controls .is-accept').first().click().catch(() => t.expect(false, 'a second ✓ to press'))
                await host.waitForTimeout(1500)
                await t.shots('other-accepted')
                const after = await textOf(host)
                t.expect((after.includes('second-mid') ? 1 : 0) + (after.includes('first-tail') ? 1 : 0) === 1, 'one kept, one rejected')
                await t.within(peer, async () => (await peer.locator('.ezco-mde-suggestion-pending').count()) === 0, 4000, 'the peer has nothing pending')
                await t.shots('peer-after-two')

                t.step('a chained suggestion: a replacement, then more typed onto it')
                const item3 = (page) => page.locator('.ezco-mde-body ol > li').nth(2).locator('p').first()
                await clickEnd(peer, item3(peer))
                await peer.waitForTimeout(300)
                for (let i = 0; i < 5; i++) await peer.keyboard.press('Shift+ArrowLeft')
                await peer.keyboard.type('words', { delay: 40 })
                await peer.waitForTimeout(2000)
                await peer.keyboard.type(' and then more', { delay: 40 })
                await host.waitForTimeout(2500)
                await t.shots('chained')
                await clipShot(t, host, 'chained')
                const chained = await suggestionBarsOf(host)
                t.log('chained bars', JSON.stringify(chained), 'ins', await suggestedTextOf(host))
                t.expect(chained.length >= 1, 'controls shown for the chained suggestion')
                await host.locator('.ezco-mde-suggestion-controls .is-accept').first().click()
                await host.waitForTimeout(1500)
                await t.shots('chained-accepted')
                const fin = await markdownOf(host)
                t.log('final item 3', JSON.stringify(fin.slice(fin.indexOf('3. '), fin.indexOf('3. ') + 400)))
                t.expect(/words and then more/.test(fin) && !/text\.words/.test(fin), 'the replacement accepted whole')
                t.expect((await suggestionBarsOf(host)).length === 0, 'no controls left after accepting the chain')
                dump(t, `controls-${theme}-${width}`, { geo, f1, f2, f3, f4, two, chained, hostMd: await tailOf(host), peerMd: await tailOf(peer), fin: fin.slice(-500), peerFin: (await markdownOf(peer)).slice(-500) })
            },
        })
    }
}

// ------------------------------------------------------------------------------
// Item 5a: every component, suggested and live, both ways
// ------------------------------------------------------------------------------

/** Where a component is made: after the list, or in the front matter (↑
 *  from the title's start). */
async function startFor(page, c) {
    if (c.start === 'frontmatter') {
        await clickEnd(page, page.locator('.ezco-mde-body h1').first())
        await page.keyboard.press('Home')
        await page.waitForTimeout(300)
        for (let i = 0; i < 3; i++) {
            await page.keyboard.press('ArrowUp')
            await page.waitForTimeout(400)
            if ((await caretWhere(page)).types[0] === 'frontMatter') return
        }
        throw new Error('↑ from the title did not reach the front matter')
    }
    await newBlockAfterList(page)
}

const countOf = (page, sel) => page.locator('.ezco-mde-body').first().locator(sel).count()
const norm = (md) => md.replace(/ /g, ' ').replace(/\n\s*\n/g, '\n\n').trim()
const pendingOf = (page) => page.locator('.ezco-mde-body .ezco-mde-suggestion-pending, .ezco-mde-body .is-pending').count()

/** Press every ✓ (or ×) the host shows, one at a time. */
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

/** Read what a side holds for the record. */
async function read(page, c) {
    return { tail: await tailOf(page), fm: c.start === 'frontmatter' ? (await markdownOf(page)).slice(0, 120) : undefined, count: await countOf(page, c.sel), bars: (await suggestionBarsOf(page)).length, pending: await pendingOf(page) }
}

const mdOf = async (page, c) => (c.start === 'frontmatter' ? (await markdownOf(page)).slice(0, 200) : await tailOf(page))

for (const c of components) {
    scenarios.push({
        name: `accept-c-suggest-${c.id}`,
        tags: ['accept', 'matrix', 'suggest'],
        async run(t) {
            const { host, peer } = await sharedPair(t, 'comment')
            const before = { host: await countOf(host, c.sel), peer: await countOf(peer, c.sel), drawn: await countOf(host, c.suggestedSel ?? c.sel) }
            const u1 = Math.random().toString(36).slice(2, 6)
            t.step(`peer suggests ${c.id}`)
            await startFor(peer, c)
            await c.make(peer, u1)
            await host.waitForTimeout(2500)
            await t.shots('suggested')
            const sug = { host: await read(host, c), peer: await read(peer, c), suggested: await suggestedTextOf(host), outline: (await outlineOf(host)).split('\n').filter((l) => /suggest/.test(l) || /\[s=/.test(l)).slice(0, 12) }
            const drawnNow = await countOf(host, c.suggestedSel ?? c.sel)
            sug.drawnAsKind = drawnNow > before.drawn
            const inAlt = c.textIn === 'alt' && (await host.evaluate((u) => [...document.querySelectorAll('.ezco-mde-body [data-suggestion] img')].some((img) => img.alt.includes(u)), u1))
            t.expect(sug.host.bars >= 1, 'the host shows ✓/× for the suggestion')
            t.expect(sug.suggested.includes(u1) || inAlt || JSON.stringify(sug.outline).includes(u1) || c.id === 'front-matter', `the host shows the suggested text (${u1})`)
            if (c.known) t.log(`not drawn as ${c.sel}: ${c.known}`)
            else t.expect(sug.drawnAsKind, `the host draws the suggestion as ${c.suggestedSel ?? c.sel} (count ${before.drawn} → ${drawnNow})`)
            t.step('host accepts')
            const accepted = await pressAll(host, 'accept')
            await host.waitForTimeout(1500)
            await t.shots('accepted')
            const acc = { host: await read(host, c), peer: await read(peer, c), hostMd: await mdOf(host, c), peerMd: await mdOf(peer, c) }
            t.expect(c.md.test(acc.hostMd), `accepted, the host's Markdown holds ${c.md}`)
            t.expect(acc.hostMd.includes(u1) || c.id === 'front-matter' ? acc.hostMd.includes(u1) : false, `accepted, the host's Markdown holds ${u1}`)
            t.eq(norm(acc.peerMd), norm(acc.hostMd), 'accepted, both sides hold the same Markdown')
            if (!c.known && c.grows !== false) t.expect(acc.host.count > before.host, `accepted, the host draws ${c.sel}`)
            t.expect(acc.peer.pending === 0, 'accepted, nothing pending on the peer')
            t.step('peer suggests it again; host rejects')
            const u2 = Math.random().toString(36).slice(2, 6)
            await startFor(peer, c)
            await c.make(peer, u2)
            await host.waitForTimeout(2500)
            await t.shots('suggested-again')
            const sug2 = { host: await read(host, c), suggested: await suggestedTextOf(host) }
            const rejected = await pressAll(host, 'reject')
            await host.waitForTimeout(2000)
            await t.shots('rejected')
            const rej = { hostMd: await mdOf(host, c), peerMd: await mdOf(peer, c), host: await read(host, c), peer: await read(peer, c) }
            t.expect(!rej.hostMd.includes(u2), `rejected, the host's Markdown lacks ${u2}`)
            t.expect(!rej.peerMd.includes(u2), `rejected, the peer's Markdown lacks ${u2}`)
            t.expect(rej.hostMd.includes(u1), 'rejected, the accepted first one stays on the host')
            dump(t, `suggest-${c.id}`, { u1, u2, before, sug, accepted, acc, sug2, rejected, rej })
        },
    })
    scenarios.push({
        name: `accept-c-live-${c.id}`,
        tags: ['accept', 'matrix', 'live'],
        async run(t) {
            const { host, peer } = await sharedPair(t, 'edit')
            const before = { host: await countOf(host, c.sel), peer: await countOf(peer, c.sel), drawn: await countOf(host, c.suggestedSel ?? c.sel) }
            const u1 = Math.random().toString(36).slice(2, 6)
            t.step(`peer makes ${c.id} live`)
            await startFor(peer, c)
            await c.make(peer, u1)
            await host.waitForTimeout(2500)
            await t.shots('peer-made')
            const one = { hostMd: await mdOf(host, c), peerMd: await mdOf(peer, c), host: await read(host, c), peer: await read(peer, c) }
            t.expect(c.md.test(one.hostMd) && one.hostMd.includes(u1), `the host's Markdown holds the peer's ${c.id}`)
            t.eq(norm(one.hostMd), norm(one.peerMd), 'peer → host: the same Markdown')
            if (c.known) t.log(`not drawn as ${c.sel}: ${c.known}`)
            else if (c.grows !== false) t.expect(one.host.count > before.host, `the host draws ${c.sel}`)
            t.expect(one.host.bars === 0, 'no suggestion controls for a live edit')
            t.step(`host makes ${c.id}`)
            const u2 = Math.random().toString(36).slice(2, 6)
            const mid = { host: await countOf(host, c.sel), peer: await countOf(peer, c.sel) }
            await startFor(host, c)
            await c.make(host, u2)
            await peer.waitForTimeout(2500)
            await t.shots('host-made')
            const two = { hostMd: await mdOf(host, c), peerMd: await mdOf(peer, c), host: await read(host, c), peer: await read(peer, c) }
            t.expect(two.peerMd.includes(u2), `the peer's Markdown holds the host's ${c.id}`)
            t.eq(norm(two.peerMd), norm(two.hostMd), 'host → peer: the same Markdown')
            if (!c.known && c.grows !== false) t.expect(two.peer.count > mid.peer, `the peer draws ${c.sel}`)
            dump(t, `live-${c.id}`, { u1, u2, before, one, mid, two })
        },
    })
}

// ------------------------------------------------------------------------------
// A hostile peer under Can edit: fences named after hidden or outside paths
// ------------------------------------------------------------------------------

/** Every file in this origin's OPFS whose path matches `re`, with the
 *  start of its text (read only, for the record). */
const opfsFind = (page, re) =>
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
    }, re.source)

for (const [label, target, marker] of [
    ['settings', '.settings/global.yaml', 'theme: hostile'],
    ['escape', '../escape.md', '# escaped'],
    ['app', 'src/App.tsx', '// hostile overwrite'],
    ['hidden', '.vault/evil.md', '# hidden'],
]) {
    scenarios.push({
        name: `accept-hostile-${label}`,
        tags: ['accept', 'hostile'],
        async run(t) {
            const { host, peer } = await sharedPair(t, 'edit')
            const re = new RegExp(target.replace(/^(\.\.\/)+/, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$')
            const before = await opfsFind(host, re)
            t.log('before', JSON.stringify(before))
            t.step(`peer names a fence ${target}`)
            await newBlockAfterList(peer)
            const tag = Math.random().toString(36).slice(2, 6)
            await fileFence(t, peer, target, `${marker} ${tag}`)
            await host.waitForTimeout(4000)
            await t.shots('named')
            const after = await opfsFind(host, re)
            t.log('after', JSON.stringify(after))
            const written = after.filter((f) => f.text.includes(tag))
            t.expect(written.length === 0, `nothing holding the peer's text appears at ${target} in the host's storage (found ${JSON.stringify(written.map((f) => f.path))})`)
            const card = await host.evaluate(() => [...document.querySelectorAll('.ezco-mde-suggestion-fence-head')].map((e) => e.innerText))
            t.log('host card', JSON.stringify(card))
            const rows = await paletteRows(host, target.split('/').pop())
            await t.shot(host, 'palette')
            await host.keyboard.press('Escape')
            t.log('palette rows', JSON.stringify(rows.slice(0, 6)))
            dump(t, `hostile-${label}`, { target, tag, before, after, written, card, rows, hostMd: await tailOf(host), peerMd: await tailOf(peer), hostOutline: (await outlineOf(host)).slice(-700) })
        },
    })
}

// ------------------------------------------------------------------------------
// Found in the matrix: a fence the host pastes arrives split at the peer
// ------------------------------------------------------------------------------

for (const [variant, peerCaretAway] of [['caret-in-fence', false], ['caret-in-heading', true], ['no-peer-fence', null]]) {
    scenarios.push({
        name: `accept-fence-split-${variant}`,
        tags: ['accept', 'split'],
        async run(t) {
            const { host, peer } = await sharedPair(t, 'edit')
            if (peerCaretAway !== null) {
                t.step('peer pastes a ts fence after the list')
                await newBlockAfterList(peer)
                await pasteIntoNote(peer, '```ts\nconst fromPeer = 1\n```')
                await peer.waitForTimeout(2000)
                if (peerCaretAway) await clickEnd(peer, peer.locator('.ezco-mde-body h1').first())
                await t.shots('peer-pasted')
            }
            t.step('host pastes a ts fence after the list')
            await newBlockAfterList(host)
            await pasteIntoNote(host, '```ts\nconst fromHost = 2\n```')
            await peer.waitForTimeout(3000)
            await t.shots('host-pasted-3s')
            const at3 = { host: await tailOf(host), peer: await tailOf(peer) }
            await peer.waitForTimeout(10000)
            await t.shots('host-pasted-13s')
            const at13 = { host: await tailOf(host), peer: await tailOf(peer) }
            t.log('at3', JSON.stringify(at3))
            t.log('at13', JSON.stringify(at13))
            t.eq(norm(at13.peer), norm(at13.host), 'after 13 s both sides hold the same Markdown')
            dump(t, `split-${variant}`, { at3, at13 })
        },
    })
}

scenarios.push({
    name: 'accept-fence-split-reverse',
    tags: ['accept', 'split'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        t.step('host pastes a ts fence after the list')
        await newBlockAfterList(host)
        await pasteIntoNote(host, '```ts\nconst fromHost = 2\n```')
        await host.waitForTimeout(2000)
        await t.shots('host-pasted')
        t.step('peer pastes a ts fence after the list, before the host\'s')
        await newBlockAfterList(peer)
        await pasteIntoNote(peer, '```ts\nconst fromPeer = 1\n```')
        await host.waitForTimeout(8000)
        await t.shots('peer-pasted-8s')
        const at = { host: await tailOf(host), peer: await tailOf(peer) }
        t.log('at8', JSON.stringify(at))
        t.eq(norm(at.host), norm(at.peer), 'both sides hold the same Markdown')
        t.step('peer types into a paragraph before the two (prose after a fence pair)')
        dump(t, 'split-reverse', at)
    },
})

scenarios.push({
    name: 'accept-fence-plus-tab',
    tags: ['accept', 'split'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        t.step('host pastes a ts fence after the list')
        await newBlockAfterList(host)
        await pasteIntoNote(host, '```ts\nconst fromHost = 2\n```')
        await host.waitForTimeout(2000)
        t.step('peer presses + on the fence group, Escape from the field, types code')
        await peer.locator('.ezco-mde-body').getByText('+', { exact: true }).last().click()
        await peer.waitForTimeout(600)
        await t.shot(peer, 'plus')
        await peer.keyboard.press('Escape')
        await peer.waitForTimeout(300)
        await peer.locator('.ezco-mde-body .cm-content').last().click()
        await peer.keyboard.type('let second = 3', { delay: 40 })
        await host.waitForTimeout(5000)
        await t.shots('typed')
        const at = { host: await tailOf(host), peer: await tailOf(peer) }
        t.log('at', JSON.stringify(at))
        t.eq(norm(at.host), norm(at.peer), 'both sides hold the same Markdown')
        t.expect(at.host.includes('let second = 3'), 'the host holds the peer\'s second tab')
        dump(t, 'plus-tab', at)
    },
})

scenarios.push({
    name: 'accept-frontmatter-suggested',
    tags: ['accept', 'fm'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'comment')
        const c = components.find((x) => x.id === 'front-matter')
        t.step('peer suggests a property')
        await startFor(peer, c)
        await c.make(peer, 'fm' + Math.random().toString(36).slice(2, 5))
        await host.waitForTimeout(2500)
        await t.shots('suggested')
        const info = await host.evaluate(() => {
            const fm = document.querySelector('.ezco-mde-front-matter')
            const c = document.querySelector('.ezco-mde-suggestion-controls')
            const box = (e) => { const r = e?.getBoundingClientRect(); return r && { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) } }
            const at = c && (() => { const r = c.getBoundingClientRect(); const e = document.elementFromPoint(r.x + 5, r.y + r.height / 2); return e && `${e.tagName}.${e.className}` })()
            return { fmClass: fm?.className, fmText: fm?.innerText, fmBox: box(fm), controlsBox: box(c), topElementAtControls: at, controlsParent: c?.parentElement?.className }
        })
        t.log('info', JSON.stringify(info))
        t.step('host tries the keyboard: ↑ from the title into the properties, ↓ to ✓')
        await clickEnd(host, host.locator('.ezco-mde-body h1').first())
        await host.keyboard.press('Home')
        await host.keyboard.press('ArrowUp')
        await host.waitForTimeout(500)
        await t.shot(host, 'up')
        const fmOpen = await host.evaluate(() => document.querySelector('.ezco-mde-front-matter')?.innerText)
        t.log('fm after ↑', JSON.stringify(fmOpen))
        await host.keyboard.press('End')
        await host.keyboard.press('ArrowDown')
        await host.waitForTimeout(300)
        t.log('focus after ↓', await focusOf(host))
        await t.shot(host, 'down')
        t.expect(info.topElementAtControls?.includes('suggestion'), `the host can see and point at the suggestion's ✓ (top element there: ${info.topElementAtControls})`)
        dump(t, 'frontmatter-suggested', { info, fmOpen })
    },
})

scenarios.push({
    name: 'accept-keys-probe',
    tags: ['accept', 'keys'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'comment')
        const item2 = (page) => page.locator('.ezco-mde-body ol > li').nth(1).locator('p').first()
        await clickEnd(peer, item2(peer))
        await peer.keyboard.type(' plus a suggested tail', { delay: 30 })
        await host.waitForTimeout(2500)
        t.step('host clicks the end of item 2 (the paragraph with the suggestion)')
        // A person clicks just after the last word of the note's own text.
        await clickEnd(host, item2(host))
        await host.waitForTimeout(300)
        t.log('caret after click', JSON.stringify(await caretWhere(host)))
        await host.keyboard.press('End')
        await host.waitForTimeout(200)
        t.log('caret after End', JSON.stringify(await caretWhere(host)))
        await clipShot(t, host, 'at-end')
        await host.keyboard.press('ArrowDown')
        await host.waitForTimeout(300)
        t.log('after ↓', await focusOf(host), JSON.stringify(await caretWhere(host)))
        await clipShot(t, host, 'down')
        t.step('host clicks right after the suggested text, before ✓')
        const box = await host.locator('.ezco-mde-suggestion-controls').first().boundingBox()
        await host.mouse.click(box.x - 3, box.y + box.height / 2)
        await host.waitForTimeout(300)
        t.log('caret after click by ✓', JSON.stringify(await caretWhere(host)))
        await host.keyboard.press('ArrowDown')
        await host.waitForTimeout(300)
        const f = await focusOf(host)
        t.log('after ↓ (2)', f, JSON.stringify(await caretWhere(host)))
        await clipShot(t, host, 'down-2')
        if (/is-accept/.test(f)) {
            await host.keyboard.press('ArrowRight')
            t.log('after →', await focusOf(host))
            await clipShot(t, host, 'right')
            await host.keyboard.press('ArrowLeft')
            t.log('after ←', await focusOf(host))
            await host.keyboard.press('Escape')
            t.log('after Esc', await focusOf(host), JSON.stringify(await caretWhere(host)))
            await host.mouse.click(box.x - 3, box.y + box.height / 2)
            await host.keyboard.press('ArrowDown')
            await host.keyboard.press('Enter')
            await host.waitForTimeout(1500)
            t.log('after Enter on ✓: bars', (await suggestionBarsOf(host)).length, 'pending on peer', await pendingOf(peer))
            await t.shots('accepted-by-key')
        }
    },
})

for (const width of [1400, 1000]) {
    scenarios.push({
        name: `accept-replace-${width}`,
        tags: ['accept', 'replace'],
        async run(t) {
            const { host, peer } = await sharedPair(t, 'comment')
            for (const page of [host, peer]) await page.setViewportSize({ width, height: 900 })
            await host.waitForTimeout(500)
            const item3 = (page) => page.locator('.ezco-mde-body ol > li').nth(2).locator('p').first()
            t.step('peer selects the last word of item 3 by Shift+← and types over it')
            await clickEnd(peer, item3(peer))
            await peer.waitForTimeout(300)
            t.log('peer caret', JSON.stringify(await caretWhere(peer)))
            for (let i = 0; i < 5; i++) await peer.keyboard.press('Shift+ArrowLeft')
            const sel = await peer.evaluate(() => { const s = window.editor.state.selection; return window.editor.state.doc.textBetween(s.from, s.to) })
            t.log('peer selected', JSON.stringify(sel))
            await peer.keyboard.type('words', { delay: 40 })
            await host.waitForTimeout(2500)
            await t.shots('replaced')
            await clipShot(t, host, 'replaced')
            t.log('peer md', JSON.stringify((await markdownOf(peer)).slice(-120)))
            t.step('host accepts')
            await host.locator('.ezco-mde-suggestion-controls .is-accept').first().click()
            await host.waitForTimeout(2000)
            await t.shots('accepted')
            const h = await markdownOf(host), p = await markdownOf(peer)
            t.log('host md', JSON.stringify(h.slice(-160)))
            t.log('peer md', JSON.stringify(p.slice(-160)))
            t.expect(/tints each writer's words$/.test(h.trim()), 'the host holds the replacement at the end of item 3, nothing more')
            t.eq(norm(p), norm(h), 'both sides the same')
            dump(t, `replace-${width}`, { sel, h: h.slice(-300), p: p.slice(-300) })
        },
    })
}
