// ==============================================================================
// The focus on load (m3 `focus`)
// ==============================================================================
//
// Acceptance F3/G4: opening `test.md`, the note scrolled to the *Virtual
// filesystem* code block and that block's tab field took the focus; after a
// reload, a click at the end of a line, Enter and typing put the keys into
// the field (`src/App.tsxBeta line here`). The cause was the code block's
// file read arriving after the click and moving the note's caret into the
// block (codeblock.ts `forwardUpdate`).
//
// One side: nothing here is live. The page is the plain demo (no `?ws`),
// which opens `test.md` as the maintainer's did.

import { textOf, waitFor } from './lib.mjs'

// ------------------------------------------------------------------------------
// Reading where the focus and the scroll are
// ------------------------------------------------------------------------------

/** What holds the focus, how far the note is scrolled, and the toolbar
 *  fields of the note's code blocks (their values). */
const focusOf = (page) =>
    page.evaluate(() => {
        const active = document.activeElement
        const scroller = document.querySelector('.mac-body')
        const { selection } = window.editor.state
        return {
            focus: active === window.editor.view.dom ? 'note' : `${active?.tagName ?? ''}.${String(active?.className ?? '').split(' ')[0]}`,
            scrollTop: Math.round(scroller?.scrollTop ?? -1),
            block: `${selection.$from.parent.type.name}:${selection.$from.parent.textContent.slice(0, 50)}`,
            fields: [...document.querySelectorAll('.ezco-mde-body .cm-toolbar-input')].map((f) => f.value),
        }
    })

/** The line the maintainer clicked: its end, on screen. */
const lineOf = (page) => page.locator('.ezco-mde-body p', { hasText: 'This editor supports' }).first()

async function clickEndOf(page, locator) {
    const { x, y } = await locator.evaluate((el) => {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
        let last = null
        for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.textContent.trim()) last = node
        const range = document.createRange()
        range.setStart(last, Math.max(0, last.length - 1))
        range.setEnd(last, last.length)
        const rects = range.getClientRects()
        const r = rects[rects.length - 1]
        return { x: r.right - 1, y: r.top + r.height / 2 }
    })
    // Held as a hand holds it: a press released in the same instant (0 ms)
    // right after the note loads left Chromium's selection where it was
    // (no selectionchange; the base did the same; SESSION.md).
    await page.mouse.click(x, y, { delay: 80 })
}

/** Open the plain demo (`test.md`) and wait for its text. */
async function openTestNote(page, url, reload = false) {
    if (reload) await page.reload({ waitUntil: 'domcontentloaded' })
    else await page.goto(url, { waitUntil: 'domcontentloaded' })
    await waitFor(page, () => page.evaluate(() => !!window.editor && window.editor.getText().includes('Virtual filesystem')), 300_000, 'test.md to open')
}

/** The code blocks have read their files: the `src/App.tsx` block shows
 *  the file's lines (its fence in test.md is empty). */
/** The note has stopped changing for `quiet` ms (the runner's seeds,
 *  written again on each load, reload test.md several times in its first
 *  second), its code blocks' files read. */
async function settled(page, quiet = 800) {
    let last = null
    let since = Date.now()
    await waitFor(page, async () => {
        const now = await page.evaluate(() => window.editor.state.doc.content.size)
        if (now !== last) {
            last = now
            since = Date.now()
        }
        return Date.now() - since >= quiet && (await filesRead(page))
    }, 60_000, 'the note to settle')
}

const filesRead = (page) => page.evaluate(() => [...document.querySelectorAll('.ezco-mde-body .cm-editor[data-fence]')].some((e) => e.querySelector('.cm-toolbar-input')?.value.includes('App.tsx') && (e.querySelector('.cm-content')?.textContent.length ?? 0) > 0))

/** The runner's init script has the seeds written again on every load,
 *  and each seed written reloads the note (test.md several times in the
 *  first second), which a reader's reload does not do. The page keeps the
 *  stamp across its reload (in its session), so the reload is the
 *  reader's: what was typed stays and the note loads once. */
async function keepSeedsOnReload(page) {
    await page.context().addInitScript(() => {
        const stamp = sessionStorage.getItem('focus-scenario-seeds')
        if (stamp) localStorage.setItem('ezco-demo-seeds', stamp)
    })
    await page.evaluate(() => sessionStorage.setItem('focus-scenario-seeds', localStorage.getItem('ezco-demo-seeds') ?? ''))
}

export const scenarios = [
    {
        name: 'focus-on-load',
        tags: ['focus'],
        async run(t) {
            const page = await t.host()
            t.step('open test.md')
            await openTestNote(page, t.url)
            await t.within(page, () => filesRead(page), 60_000, 'the code blocks to read their files')
            // The steal came 0.5–3 s in: give it time.
            await page.waitForTimeout(3000)
            const at = await focusOf(page)
            t.log(JSON.stringify(at))
            await t.shot(page, 'loaded')
            t.expect(!at.focus.includes('cm-toolbar-input'), `no code block's field holds the focus (${at.focus})`)
            t.eq(at.scrollTop, 0, 'the note is at its top')
        },
    },
    {
        name: 'focus-reload-then-type',
        tags: ['focus'],
        async run(t) {
            const page = await t.host()
            const tag = Math.random().toString(36).slice(2, 7)
            t.step('type a line after "This editor supports Markdown syntax."')
            await openTestNote(page, t.url)
            await settled(page)
            await lineOf(page).scrollIntoViewIfNeeded()
            await clickEndOf(page, lineOf(page))
            await page.keyboard.press('Enter')
            await page.keyboard.type(`Alpha ${tag}.`, { delay: 30 })
            await page.waitForTimeout(1500)
            await t.shot(page, 'typed-alpha')

            await keepSeedsOnReload(page)
            t.step('reload, click the same line\'s end at once, Enter, type')
            await openTestNote(page, t.url, true)
            const loaded = await focusOf(page)
            t.log(`on load: ${JSON.stringify(loaded)}`)
            await t.shot(page, 'reloaded')
            t.expect(!loaded.focus.includes('cm-toolbar-input'), `on load no code block's field holds the focus (${loaded.focus})`)
            // As a person does: as soon as the note is there, not after
            // its code blocks have read their files.
            await lineOf(page).scrollIntoViewIfNeeded()
            await clickEndOf(page, lineOf(page))
            await page.keyboard.press('Enter')
            await page.keyboard.type(`Beta ${tag} line here`, { delay: 60 })
            await t.within(page, () => filesRead(page), 60_000, 'the code blocks to read their files')
            await page.waitForTimeout(1500)
            const at = await focusOf(page)
            t.log(JSON.stringify(at))
            await t.shot(page, 'typed-beta')
            t.eq(at.focus, 'note', 'the note holds the focus')
            t.expect(!at.fields.some((f) => f.includes('Beta')), `no code block's field took the keys (${JSON.stringify(at.fields)})`)
            const text = await textOf(page)
            const around = (word) => { const i = text.indexOf(word); return i < 0 ? null : JSON.stringify(text.slice(Math.max(0, i - 40), i + 30)) }
            t.log(`Beta in the note: ${around(`Beta ${tag}`)}; Alpha: ${around(`Alpha ${tag}`)}; the click's line is followed by: ${JSON.stringify(text.split('This editor supports Markdown syntax.')[1]?.slice(0, 40))}`)
            t.expect(text.includes(`This editor supports Markdown syntax.\n\nBeta ${tag} line here\n\nAlpha ${tag}.`), 'the line typed stands right after the line clicked, Alpha after it')
            t.eq(at.scrollTop < 400, true, `the note stayed near its top (${at.scrollTop})`)

            // (Nothing to undo: the next page's load writes the seeds again.)
            await page.evaluate(() => sessionStorage.removeItem('focus-scenario-seeds'))
        },
    },
    {
        // A saved note with a lone empty fence: its field took the focus on
        // every load (`wasCreatedEmpty` did not tell a typed fence from a
        // loaded one). A fence typed with ``` still opens its field.
        name: 'focus-empty-fence-reload',
        tags: ['focus'],
        async run(t) {
            const page = await t.host()
            t.step('type ``` on a new line after "This editor supports Markdown syntax."')
            await openTestNote(page, t.url)
            await settled(page)
            await lineOf(page).scrollIntoViewIfNeeded()
            await clickEndOf(page, lineOf(page))
            await page.keyboard.press('Enter')
            await page.keyboard.type('```', { delay: 60 })
            await t.within(page, async () => (await focusOf(page)).focus.includes('cm-toolbar-input'), 3000, 'the typed fence to open its field')
            await t.shot(page, 'typed-fence')
            // Back in the note, the fence saved as it is (empty).
            await clickEndOf(page, lineOf(page))
            await t.within(page, () => page.evaluate(() => window.editor.storage.markdown.getMarkdown().includes('Markdown** syntax.\n\n```\n```')), 3000, 'the empty fence in the note')
            await page.waitForTimeout(1500)

            await keepSeedsOnReload(page)
            t.step('reload')
            await openTestNote(page, t.url, true)
            await t.within(page, () => filesRead(page), 60_000, 'the code blocks to read their files')
            await page.waitForTimeout(3000)
            const at = await focusOf(page)
            t.log(JSON.stringify(at))
            await t.shot(page, 'reloaded')
            t.expect(await page.evaluate(() => window.editor.storage.markdown.getMarkdown().includes('Markdown** syntax.\n\n```\n```')), 'the empty fence still in the note')
            t.expect(!at.focus.includes('cm-toolbar-input'), `no code block's field holds the focus (${at.focus})`)
            t.eq(at.scrollTop, 0, 'the note is at its top')
            await page.evaluate(() => sessionStorage.removeItem('focus-scenario-seeds'))
        },
    },
]
