// SPDX-License-Identifier: AGPL-3.0-only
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

import { clickAt, focusedFieldAnswered, typeKeys, drawn, fileOpen, frames, idle, openFile, selectionRead, waitFor } from './lib.mjs'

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
    await page.goto(t.plain, { waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() => !!window.editor && window.editor.getText().includes('This editor supports'), null, { timeout: 120_000 })
    await settledNote(page)
    return page
}

/** The note loaded and still: the editor idle (its code blocks have read
 *  their files, nothing is saving) and what that drew drawn. What the old
 *  focus steal needed to happen (a block's file arriving) has happened. */
async function settledNote(page) {
    await idle(page, 30_000)
    await frames(page)
    await idle(page, 30_000)
}

async function reload(page, needle) {
    await page.evaluate((key) => sessionStorage.setItem('accept-focus-seeds', localStorage.getItem(key) ?? ''), SEEDS)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForFunction((n) => !!window.editor && !!window.editor.storage.testing && window.editor.getText().includes(n), needle, { timeout: 60_000 })
    await settledNote(page)
}

/** Until the note's scroller has not moved for three frames (a smooth
 *  scroll moves it every frame while it runs). */
const scrollAtRest = (page) =>
    page.evaluate(
        () =>
            new Promise((resolve) => {
                const scroller = document.querySelector('.mac-body')
                let last = scroller.scrollTop
                let same = 0
                const tick = () => {
                    const now = scroller.scrollTop
                    same = now === last ? same + 1 : 0
                    last = now
                    if (same >= 3) resolve()
                    else requestAnimationFrame(tick)
                }
                requestAnimationFrame(tick)
            }),
    )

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
    // The note at rest first: a click on a comment's card scrolls the note
    // to the comment's text (smoothly, 19 000 px in test.md), and a point
    // measured while that ran was clicked off the screen once the scroll
    // had moved on (accept-focus-comment-card-then-click: "the keys land
    // where clicked (elsewhere)"). The old wait gave the scroll 20 frames.
    await scrollAtRest(page)
    let pt = await at()
    for (let i = 0; i < 80 && !pt.vis; i++) {
        await page.mouse.move(700, 450)
        await page.mouse.wheel(0, pt.y < 0 ? Math.max(-1500, pt.y - 300) : Math.min(1500, pt.y - 300))
        await scrollAtRest(page)
        pt = await at()
    }
    // Pressed until the press is seen, then released (`clickAt`): a press
    // released in the same instant is lost in Chromium now and then (no
    // selectionchange; the caret stays at the note's start).
    await clickAt(page, pt.x, pt.y)
    // A person's hand: Chromium's ProseMirror reads the click's selection a
    // moment after the mouseup; a key at once acts on the old one. A click
    // in the note gives it the focus: until it has it and has read the
    // caret (a click lost, the bug this pass records, times out here and
    // the assertion after says so).
    await waitFor(page, () => page.evaluate(() => window.editor.view.hasFocus()), 2000, 'the note to take the focus')
    await selectionRead(page)
}

/** Once the note has settled (its blocks' files read, the editor idle):
 *  what holds the focus when it is a code block's tab field, or null. The
 *  steal came with a block's file arriving; once every block has its file
 *  it has happened or will not. (It used to watch the clock for 3-4 s.) */
async function stolen(page) {
    await settledNote(page)
    const f = await focusOf(page)
    return f.where === 'code tab field' ? f : null
}

async function createNote(page, name) {
    const field = page.locator('.mac-titlebar .cm-toolbar-input').first()
    await field.click()
    await page.keyboard.press('Control+KeyA')
    await typeKeys(page, name)
    const selected = () => page.evaluate(() => document.querySelector('.mac-titlebar .cm-search-results .selected')?.textContent.trim() ?? '')
    await waitFor(page, () => page.evaluate(() => [...document.querySelectorAll('.mac-titlebar .cm-search-result')].some((r) => /Create new file/.test(r.textContent))), 8000, 'the Create new file row')
    for (let i = 0; i < 8 && !/Create new file/.test(await selected()); i++) await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await waitFor(page, async () => (await field.inputValue()).includes(name) && (await page.evaluate(() => window.editor.getText().trim() === '')), 20_000, 'the new note')
    await fileOpen(page, name)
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
            t.eq(await stolen(page), null, 'no code tab field holds the focus on load')
            t.eq(await page.evaluate(() => document.querySelector('.mac-body').scrollTop), 0, 'the note is not scrolled on load')
            await t.shots('loaded')
            t.step('the end of "This editor supports…", Enter, Alpha.')
            await clickEnd(page, 'This editor supports')
            await page.keyboard.press('Enter')
            await typeKeys(page, alpha)
            // Saved before the reload.
            await idle(page)
            await t.shots('alpha')
            t.step('reload')
            await reload(page, alpha)
            t.eq(await stolen(page), null, 'no code tab field holds the focus after the reload')
            t.eq(await page.evaluate(() => document.querySelector('.mac-body').scrollTop), 0, 'the note is not scrolled after the reload')
            await t.shots('reloaded')
            t.step('the same place, Enter, Beta line here')
            await clickEnd(page, 'This editor supports')
            await page.keyboard.press('Enter')
            await typeKeys(page, 'Beta line here')
            await drawn(page)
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
            await typeKeys(page, '```')
            await t.within(page, async () => (await focusOf(page)).where === 'code tab field', 3000, 'a typed fence focuses its field')
            await t.shots('fence-typed')
            t.step('click out, wait, reload')
            // A marker typed alongside: if it is gone after the reload too,
            // the runner's seed rewrite won (a harness race seen once in
            // Firefox in four runs), not a lost fence.
            const marker = ` Mark${tag()}`
            await clickEnd(page, 'Use ')
            await typeKeys(page, marker)
            // Saved before the reload.
            await idle(page)
            t.expect((await md(page)).includes('syntax.\n\n```\n```'), 'the empty fence is in the note')
            await reload(page, 'This editor supports')
            const kept = await md(page)
            t.log(`after the reload: ${JSON.stringify(kept.slice(0, 90))}`)
            if (!kept.includes(marker.trim())) t.log('harness: the seed files were rewritten on the reload (the marker is gone too); the fence checks below are moot')
            else t.expect(kept.includes('syntax.\n\n```\n```'), 'the empty fence is still there after the reload')
            t.eq(await stolen(page), null, 'no code tab field holds the focus after the reload')
            await t.shots('reloaded')
            t.step('click and type')
            const word = ` Theta${tag()}`
            await clickEnd(page, 'Use ')
            await typeKeys(page, word)
            await drawn(page)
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
            await typeKeys(page, '```')
            // The fence made at the third backtick, its field taking the
            // focus for the name: the name typed there.
            await t.within(page, async () => (await focusOf(page)).where === 'code tab field', 3000, 'the fence’s field')
            await typeKeys(page, 'js')
            await focusedFieldAnswered(page)
            await page.keyboard.press('Enter')
            await page.keyboard.press('Enter')
            // The name taken: the caret in the code.
            await t.within(page, () => page.evaluate(() => !!document.activeElement?.classList.contains('cm-content')), 3000, 'the caret in the code')
            // The code view drawn with the caret (its first key was lost
            // when typed the instant the focus arrived).
            await frames(page)
            await idle(page)
            await typeKeys(page, 'let first = 1')
            const block = await page.locator('.ezco-mde-body .cm-editor').first().boundingBox()
            await page.mouse.click(block.x + 50, block.y + block.height + 30)
            await selectionRead(page)
            await typeKeys(page, 'After the block.')
            await idle(page)
            t.eq(await md(page), '```js\nlet first = 1\n```\n\nAfter the block.', 'the note as typed')
            await t.shots('made')
            t.step('test.md, then back through the title bar')
            await openFile(page, 'test.md')
            await fileOpen(page, 'test.md')
            await openFile(page, name)
            await fileOpen(page, name)
            t.eq(await stolen(page), null, 'no code tab field holds the focus when the note opens')
            await t.shots('back')
            t.step('the person types straight away')
            await typeKeys(page, 'Hello')
            await drawn(page)
            t.eq(await tabs(page), ['js'], 'the block\'s tab still reads js')
            await t.shots('typed-at-once')
        },
    },
    {
        name: 'accept-focus-comment-card-then-click',
        // A press held as a hand holds one (until the browser has seen it)
        // into the note right after a comment card was clicked is lost:
        // the card's redraw on the press moves the note under it. An
        // instant press (the pass's harness) got through. SESSION.md.
        tags: ['focus', 'accept', 'comments'],
        async run(t) {
            const page = await openTestNote(t)
            t.step('the caret at the end of "Use /settings…"')
            await clickEnd(page, 'Use ')
            await t.shots('caret-at-use')
            t.step('a click on alice\'s comment in the panel (1400 wide)')
            await page.mouse.click(1200, 211)
            await settledNote(page)
            await t.shots('card-clicked')
            t.step('back to the top by the wheel, a click at the end of "This editor supports…", type')
            await clickEnd(page, 'This editor supports')
            const word = ` Phi${tag()}`
            await typeKeys(page, word)
            await drawn(page)
            const m = await md(page)
            t.expect(m.includes(`syntax.${word}`), `the keys land where clicked (${m.includes(`completion${word}`) ? 'they landed at the earlier caret, after "a completion"' : 'elsewhere'})`)
            await t.shots('typed')
        },
    },
]
