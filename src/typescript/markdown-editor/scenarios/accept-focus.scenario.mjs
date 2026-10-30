// ==============================================================================
// Acceptance (mission 3, stream `focus`): nothing in a note takes the focus
// on load or when the note opens; a click places the caret; a typed fence
// still focuses its field.
// ==============================================================================
//
// Written by the acceptance pass, not the builder. Real input only; the page
// is read to assert. On wip/focus at 39d3c95:
// - the maintainer's steps (test.md, Alpha., reload, Beta): passes;
// - an empty fence saved, reload, click and type: passes;
// - ``` on a new line focuses the new block's field: passes;
// - a note that starts with a code block, opened through the title bar: the
//   block's tab field takes the focus and the first keys go into it (fails,
//   both browsers);
// - a click on the comment card, then a click into the note: Chromium keeps
//   the caret where it was before the card and the keys land there (fails,
//   Chromium only).
//
// The host page is the plain demo (test.md), not `?ws`: no peer is involved.
// The runner's init script rewrites the seed files on every load, which
// would undo what the person typed before a reload; `keepSeeds` puts the
// seed stamp back from sessionStorage, so a reload keeps the note as typed.

import { waitFor, openFile } from './lib.mjs'

const SEEDS = 'ezco-demo-seeds'
const md = (page) => page.evaluate(() => window.editor.storage.markdown.getMarkdown())
const tabs = (page) => page.evaluate(() => [...document.querySelectorAll('.ezco-mde-body .cm-toolbar-input')].map((i) => i.value))
/** What holds the focus: the note (with the caret), a code block's tab field (with its text), or another element. */
const focusOf = (page) =>
    page.evaluate(() => {
        const a = document.activeElement
        if (a === window.editor.view.dom) return { where: 'note', head: window.editor.state.selection.head }
        if (a?.classList.contains('cm-toolbar-input') && a.closest('.ezco-mde-body')) return { where: 'code tab field', value: a.value }
        return { where: a?.tagName.toLowerCase() ?? 'none' }
    })

async function openTestNote(t) {
    const page = await t.host()
    await page.context().addInitScript(([key]) => {
        const kept = sessionStorage.getItem('accept-focus-seeds')
        if (kept) localStorage.setItem(key, kept)
    }, [SEEDS])
    await page.goto(t.url, { waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() => !!window.editor && window.editor.getText().includes('This editor supports'), null, { timeout: 120_000 })
    await page.waitForTimeout(1500)
    return page
}

async function reload(page, needle) {
    await page.evaluate((key) => sessionStorage.setItem('accept-focus-seeds', localStorage.getItem(key) ?? ''), SEEDS)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForFunction((n) => !!window.editor && window.editor.getText().includes(n), needle, { timeout: 60_000 })
}

/** Where the text of the paragraph starting with `start` ends on screen, scrolled into the note's view by the wheel. */
async function clickEnd(page, start) {
    const at = () =>
        page.evaluate((s) => {
            const p = [...document.querySelectorAll('.ezco-mde-body p, .ezco-mde-body h1')].find((e) => e.textContent.trim().startsWith(s))
            if (!p) return null
            const w = document.createTreeWalker(p, NodeFilter.SHOW_TEXT)
            let last = null
            for (let n = w.nextNode(); n; n = w.nextNode()) if (n.textContent.trim()) last = n
            const r = document.createRange()
            r.setStart(last, last.length - 1)
            r.setEnd(last, last.length)
            const rr = [...r.getClientRects()].at(-1)
            const box = document.querySelector('.mac-body').getBoundingClientRect()
            return { x: rr.right - 1, y: rr.top + rr.height / 2, vis: rr.top > box.top + 10 && rr.bottom < Math.min(innerHeight, box.bottom) - 10 }
        }, start)
    let pt = await at()
    for (let i = 0; i < 80 && !pt.vis; i++) {
        await page.mouse.move(700, 450)
        await page.mouse.wheel(0, pt.y < 0 ? Math.max(-1500, pt.y - 300) : Math.min(1500, pt.y - 300))
        await page.waitForTimeout(80)
        pt = await at()
    }
    await page.waitForTimeout(300)
    pt = await at()
    await page.mouse.click(pt.x, pt.y)
    // A person's hand: Chromium's ProseMirror reads the click's selection a
    // moment after the mouseup; a key 0 ms later acts on the old one.
    await page.waitForTimeout(150)
}

/** Watch the focus for `ms`; the first time it is in a code block's tab field, or null. */
async function stolenWithin(page, ms) {
    const t0 = Date.now()
    while (Date.now() - t0 < ms) {
        const f = await focusOf(page)
        if (f.where === 'code tab field') return f
        await page.waitForTimeout(100)
    }
    return null
}

async function createNote(page, name) {
    const field = page.locator('.mac-titlebar .cm-toolbar-input').first()
    await field.click()
    await page.keyboard.press('Control+KeyA')
    await page.keyboard.type(name, { delay: 30 })
    const selected = () => page.evaluate(() => document.querySelector('.mac-titlebar .cm-search-results .selected')?.textContent.trim() ?? '')
    await waitFor(page, () => page.evaluate(() => [...document.querySelectorAll('.mac-titlebar .cm-search-result')].some((r) => /Create new file/.test(r.textContent))), 8000, 'the Create new file row')
    for (let i = 0; i < 8 && !/Create new file/.test(await selected()); i++) await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await waitFor(page, async () => (await field.inputValue()).includes(name) && (await page.evaluate(() => window.editor.getText().trim() === '')), 20_000, 'the new note')
    await page.waitForTimeout(800)
}

const tag = () => Math.random().toString(36).slice(2, 6)

export const scenarios = [
    {
        name: 'accept-focus-maintainer-steps',
        tags: ['focus', 'accept'],
        async run(t) {
            const page = await openTestNote(t)
            const alpha = `Alpha ${tag()}.`
            t.step('loaded: nothing in the note takes the focus')
            t.eq(await stolenWithin(page, 3000), null, 'no code tab field holds the focus on load')
            t.eq(await page.evaluate(() => document.querySelector('.mac-body').scrollTop), 0, 'the note is not scrolled on load')
            await t.shots('loaded')
            t.step('the end of "This editor supports…", Enter, Alpha.')
            await clickEnd(page, 'This editor supports')
            await page.keyboard.press('Enter')
            await page.keyboard.type(alpha, { delay: 50 })
            await page.waitForTimeout(1500)
            await t.shots('alpha')
            t.step('reload')
            await reload(page, alpha)
            t.eq(await stolenWithin(page, 4000), null, 'no code tab field holds the focus after the reload')
            t.eq(await page.evaluate(() => document.querySelector('.mac-body').scrollTop), 0, 'the note is not scrolled after the reload')
            await t.shots('reloaded')
            t.step('the same place, Enter, Beta line here')
            await clickEnd(page, 'This editor supports')
            await page.keyboard.press('Enter')
            await page.keyboard.type('Beta line here', { delay: 50 })
            await page.waitForTimeout(300)
            const m = await md(page)
            t.expect(m.includes(`syntax.\n\nBeta line here\n\n${alpha}`), `Beta lands under the line, above ${alpha}`)
            t.expect((await tabs(page)).includes('src/App.tsx'), 'the Virtual filesystem block still reads src/App.tsx')
            await t.shots('beta')
        },
    },
    {
        name: 'accept-focus-empty-fence-reload',
        tags: ['focus', 'accept'],
        async run(t) {
            const page = await openTestNote(t)
            t.step('``` on a new line: the new block\'s field takes the focus')
            await clickEnd(page, 'This editor supports')
            await page.keyboard.press('Enter')
            await page.keyboard.type('```', { delay: 80 })
            await page.waitForTimeout(400)
            t.eq((await focusOf(page)).where, 'code tab field', 'a typed fence focuses its field')
            await t.shots('fence-typed')
            t.step('click out, wait, reload')
            // A marker typed alongside: if it is gone after the reload too,
            // the runner's seed rewrite won (a harness race seen once in
            // Firefox in four runs), not a lost fence.
            const marker = ` Mark${tag()}`
            await clickEnd(page, 'Use ')
            await page.keyboard.type(marker, { delay: 40 })
            await page.waitForTimeout(1500)
            t.expect((await md(page)).includes('syntax.\n\n```\n```'), 'the empty fence is in the note')
            await reload(page, 'This editor supports')
            const kept = await md(page)
            t.log(`after the reload: ${JSON.stringify(kept.slice(0, 90))}`)
            if (!kept.includes(marker.trim())) t.log('harness: the seed files were rewritten on the reload (the marker is gone too); the fence checks below are moot')
            else t.expect(kept.includes('syntax.\n\n```\n```'), 'the empty fence is still there after the reload')
            t.eq(await stolenWithin(page, 4000), null, 'no code tab field holds the focus after the reload')
            await t.shots('reloaded')
            t.step('click and type')
            const word = ` Theta${tag()}`
            await clickEnd(page, 'Use ')
            await page.keyboard.type(word, { delay: 50 })
            await page.waitForTimeout(300)
            t.expect((await md(page)).includes(`${kept.includes(marker.trim()) ? marker : 'a completion'}${word}`), 'the keys land where clicked')
            if (kept.includes(marker.trim())) t.eq((await tabs(page))[0], '', 'the empty block\'s field is still empty')
            await t.shots('typed')
        },
    },
    {
        name: 'accept-focus-code-first-note-by-title-bar',
        tags: ['focus', 'accept'],
        async run(t) {
            const page = await openTestNote(t)
            const name = `first-${tag()}.md`
            t.step('Create new file, a fence first, a line after it')
            await createNote(page, name)
            await page.keyboard.type('```js', { delay: 80 })
            await page.keyboard.press('Enter')
            await page.waitForTimeout(300)
            await page.keyboard.press('Enter')
            await page.waitForTimeout(300)
            await page.keyboard.type('let first = 1', { delay: 40 })
            const block = await page.locator('.ezco-mde-body .cm-editor').first().boundingBox()
            await page.mouse.click(block.x + 50, block.y + block.height + 30)
            await page.waitForTimeout(150)
            await page.keyboard.type('After the block.', { delay: 40 })
            await page.waitForTimeout(1500)
            t.eq(await md(page), '```js\nlet first = 1\n```\n\nAfter the block.', 'the note as typed')
            await t.shots('made')
            t.step('test.md, then back through the title bar')
            await openFile(page, 'test.md')
            await page.waitForTimeout(1000)
            await openFile(page, name)
            const stolen = await stolenWithin(page, 3000)
            t.eq(stolen, null, 'no code tab field holds the focus when the note opens')
            await t.shots('back')
            t.step('the person types straight away')
            await page.keyboard.type('Hello', { delay: 60 })
            await page.waitForTimeout(400)
            t.eq(await tabs(page), ['js'], 'the block\'s tab still reads js')
            await t.shots('typed-at-once')
        },
    },
    {
        name: 'accept-focus-comment-card-then-click',
        tags: ['focus', 'accept', 'comments'],
        async run(t) {
            const page = await openTestNote(t)
            t.step('the caret at the end of "Use /settings…"')
            await clickEnd(page, 'Use ')
            await t.shots('caret-at-use')
            t.step('a click on alice\'s comment in the panel (1400 wide)')
            await page.mouse.click(1200, 211)
            await page.waitForTimeout(1000)
            await t.shots('card-clicked')
            t.step('back to the top by the wheel, a click at the end of "This editor supports…", type')
            await clickEnd(page, 'This editor supports')
            const word = ` Phi${tag()}`
            await page.keyboard.type(word, { delay: 60 })
            await page.waitForTimeout(300)
            const m = await md(page)
            t.expect(m.includes(`syntax.${word}`), `the keys land where clicked (${m.includes(`completion${word}`) ? 'they landed at the earlier caret, after "a completion"' : 'elsewhere'})`)
            await t.shots('typed')
        },
    },
]
