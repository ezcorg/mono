// ==============================================================================
// The scenarios' `t`, and helpers that act as a person does
// ==============================================================================
//
// Every helper drives the UI with real input: keys pressed, text typed,
// clicks at the place a person would click, a paste from the clipboard.
// `window.editor` is read to *assert* (the text, the Markdown, a state
// the eye reads off the screen), never to act.

import path from 'node:path'

// ------------------------------------------------------------------------------
// Waiting and reading
// ------------------------------------------------------------------------------

/** Poll `fn` (Node side; it may read the page) until it returns something
 *  truthy; that value, or a timeout error naming `what`. */
export async function waitFor(page, fn, ms = 10_000, what = 'a condition') {
    const t0 = Date.now()
    let last
    for (;;) {
        try {
            last = await fn(page)
            if (last) return last
        } catch (error) {
            last = error
        }
        if (Date.now() - t0 > ms) throw new Error(`waited ${ms} ms for ${what}${last instanceof Error ? ` (${last.message})` : ''}`)
        await page.waitForTimeout(100)
    }
}

/** The note as text (`editor.getText()`). */
export const textOf = (page) => page.evaluate(() => window.editor?.getText() ?? '')

/** The note as Markdown. */
export const markdownOf = (page) => page.evaluate(() => window.editor?.storage.markdown.getMarkdown() ?? '')

/** The live status component's words (its `title`), or null when it is
 *  hidden or absent. */
export const statusOf = (page) =>
    page.evaluate(() => {
        const status = document.querySelector('.ezco-mde-live-status')
        return status && !status.hidden ? status.getAttribute('title') : null
    })

/** The other people's carets drawn in the note: their names, and whether
 *  each bar has a box on screen. */
export const caretsOf = (page) =>
    page.evaluate(() =>
        [...document.querySelectorAll('.ezco-mde-body .ezco-mde-presence')].map((caret) => {
            const bar = caret.querySelector('.ezco-mde-presence-bar')
            const rect = bar?.getBoundingClientRect()
            return {
                name: caret.querySelector('.ezco-mde-presence-name')?.textContent ?? '',
                key: caret.dataset.author ?? '',
                visible: !!rect && rect.height > 0 && getComputedStyle(bar).visibility !== 'hidden',
            }
        }),
    )

/** What the title bar's field says (the open file's name at rest), and
 *  the rows its dropdown shows. */
export const titleBarOf = (page) =>
    page.evaluate(() => {
        const field = document.querySelector('.mac-titlebar .cm-toolbar-input')
        const rows = [...document.querySelectorAll('.mac-titlebar .cm-search-results > *')].filter((row) => row.getBoundingClientRect().height > 0)
        return { field: field?.value ?? null, rows: rows.map((row) => row.textContent?.trim() ?? '') }
    })

/** Where in the note this page's own caret is (a document position). */
export const caretPositionOf = (page) => page.evaluate(() => window.editor.state.selection.head)

/** Where the other people's carets are drawn here (document positions,
 *  read from the drawn widgets). */
export const drawnCaretPositionsOf = (page) =>
    page.evaluate(() => [...document.querySelectorAll('.ezco-mde-body .ezco-mde-presence')].map((el) => window.editor.view.posAtDOM(el, 0)))

/** The suggestions' controls in the note (✓ and ×): who (from ✓'s title),
 *  and the buttons offered (their titles). */
export const suggestionBarsOf = (page) =>
    page.evaluate(() =>
        [...document.querySelectorAll('.ezco-mde-body .ezco-mde-suggestion-controls')].map((controls) => ({
            who: controls.querySelector('.is-accept')?.getAttribute('title') ?? '',
            buttons: [...controls.querySelectorAll('button')].map((b) => b.getAttribute('title')),
        })),
    )

/** Text marked as suggested in the note (inserted or deleted, pending). */
export const suggestedTextOf = (page) =>
    page.evaluate(() => [...document.querySelectorAll('.ezco-mde-body [data-suggestion]:not(.ezco-mde-suggestion-controls)')].map((el) => {
        // The drawing's own text, without the controls inside a block.
        const copy = el.cloneNode(true)
        copy.querySelectorAll('.ezco-mde-suggestion-controls').forEach((c) => c.remove())
        return copy.textContent
    }).join(''))

/** Which engine: the commands key differs (keys.ts, `reservingBrowser`). */
const engineOf = (page) => page.context().browser()?.browserType().name() ?? 'firefox'

// ------------------------------------------------------------------------------
// Acting as a person
// ------------------------------------------------------------------------------

/** Whether the note's editable holds the focus. */
const noteFocused = (page) => page.evaluate(() => !!window.editor && document.activeElement === window.editor.view.dom)

/**
 * The command palette, by its key: ⇧⌘P (Ctrl+Shift+P here) in Chromium,
 * ⌥⌘P (Ctrl+Alt+P) in Firefox, where the browser keeps Ctrl+Shift+P for a
 * private window (CLAUDE.md, the keys rule). The key is the note's: with the
 * focus elsewhere, a click in the note first, as a person would.
 */
export async function openPalette(page) {
    if (!(await noteFocused(page))) {
        await page.locator('.ezco-mde-body').first().click({ position: { x: 40, y: 20 } })
        await waitFor(page, noteFocused, 3000, 'the note to take the focus')
    }
    await page.keyboard.press(engineOf(page) === 'firefox' ? 'Control+Alt+KeyP' : 'Control+Shift+KeyP')
    await waitFor(page, () => page.evaluate(() => document.activeElement?.classList.contains('cm-toolbar-input')), 3000, 'the palette field to take the focus')
}

/** In the palette: type `name`, wait for its row, Enter. */
export async function runCommand(page, name) {
    await openPalette(page)
    await page.keyboard.type(name, { delay: 15 })
    await waitFor(page, () => page.evaluate((n) => [...document.querySelectorAll('.cm-search-result-label')].some((row) => row.textContent?.includes(n)), name), 5000, `the palette row "${name}"`)
    await page.keyboard.press('Enter')
}

const RIGHTS_DOWN = { read: 0, comment: 1, edit: 2 }

/**
 * "Share this note…" from the palette: Tab to *Who may*, ↓ to `rights`
 * (read, comment, edit), Enter; the link as the dialog shows it, selected
 * for copying (read off the field's selection), copied (Ctrl+C), the dialog
 * closed with Escape.
 */
export async function shareNote(page, rights = 'edit') {
    await runCommand(page, 'Share this note')
    await page.locator('.ezco-mde-share-dialog').waitFor({ timeout: 5000 })
    // The dialog takes the focus a frame after it opens.
    await waitFor(page, () => page.evaluate(() => !!document.activeElement?.closest('.ezco-mde-share-dialog')), 3000, 'the share dialog to take the focus')
    await page.keyboard.press('Tab')
    for (let i = 0; i < RIGHTS_DOWN[rights]; i++) await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    const link = await waitFor(
        page,
        () =>
            page.evaluate(() => {
                const field = document.querySelector('.ezco-mde-share-link')
                if (!field || document.activeElement !== field) return null
                return field.value.slice(field.selectionStart ?? 0, field.selectionEnd ?? 0) || null
            }),
        15_000,
        'the share link, selected in the dialog',
    )
    await page.keyboard.press('Control+KeyC')
    return link
}

/**
 * Put `text` in the focused field the way a person does: on the clipboard,
 * then Ctrl+V. The clipboard is written by the page (`navigator.clipboard`,
 * granted in Chromium, allowed after the click's activation in Firefox);
 * where that fails, or the paste does not arrive, `keyboard.insertText`
 * (an IME-style insertion). Returns which was used.
 */
export async function pasteText(page, text) {
    const written = await page.evaluate((t) => navigator.clipboard.writeText(t).then(() => true, () => false), text).catch(() => false)
    if (written) {
        await page.keyboard.press('Control+KeyV')
        const arrived = await waitFor(page, () => page.evaluate((t) => (document.activeElement?.value ?? '').includes(t), text), 2000, 'the paste').catch(() => false)
        if (arrived) return 'paste'
        // Take out whatever arrived instead (another clipboard's text), as
        // a person would: select all, Backspace.
        await page.keyboard.press('Control+KeyA')
        await page.keyboard.press('Backspace')
    }
    await page.keyboard.insertText(text)
    return 'insertText'
}

/**
 * Join by the title bar: click its search field, paste the link, wait for
 * the "Open share link" prompt to be the selected row, Enter, and wait for
 * the joined note to arrive. Returns how the text went in ('paste' or
 * 'insertText').
 */
export async function joinByToolbar(page, link, { timeout = 30_000 } = {}) {
    await page.locator('.mac-titlebar .cm-toolbar-input').first().click()
    const how = await pasteText(page, link)
    await waitFor(
        page,
        () => page.evaluate(() => [...document.querySelectorAll('.cm-search-results .cm-search-result.selected, .cm-search-results [aria-selected="true"]')].some((row) => /Open share link/.test(row.textContent ?? ''))),
        5000,
        'the "Open share link" prompt, selected',
    )
    await page.keyboard.press('Enter')
    await waitFor(page, async () => (await textOf(page)).trim().length > 0, timeout, 'the shared note to open')
    return how
}

/** The palette's file search: the title bar's field, the name, Enter. */
export async function openFile(page, name) {
    const field = page.locator('.mac-titlebar .cm-toolbar-input').first()
    await field.click()
    await page.keyboard.press('Control+KeyA')
    await page.keyboard.type(name, { delay: 15 })
    await waitFor(page, () => page.evaluate((n) => [...document.querySelectorAll('.cm-search-result-label')].some((row) => row.textContent?.includes(n)), name), 5000, `a row for ${name}`)
    await page.keyboard.press('Enter')
}

/** Click into `locator`'s last line, End, and type `text` as a person
 *  does (a delay per key). */
export async function typeAt(page, locator, text, { delay = 30 } = {}) {
    await locator.scrollIntoViewIfNeeded()
    // At the start of its last line's text, then End: another person's
    // caret label can stand over a line's end (its tag above its line) and
    // take a click there, which then typed on the wrong line.
    const { x, y } = await lastLineStartOf(locator)
    // Held as a hand holds it: a press released in the same instant with
    // End right after it is lost in Chromium (no selectionchange; the focus
    // stream's SESSION.md note), and the caret stays where the load put it.
    await page.mouse.click(x, y, { delay: 80 })
    await page.keyboard.press('End')
    await page.keyboard.type(text, { delay })
}

/** Where the last line of `locator`'s text starts on screen (a little in
 *  from its first character there, the middle of the line). */
async function lastLineStartOf(locator) {
    return locator.evaluate((el) => {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
        let last = null
        // The note's own text: not a peer's name tag or a suggestion drawn
        // in it (widgets, `contenteditable="false"`), which stand elsewhere.
        const ownText = (node) => !el.contains(node.parentElement.closest('[contenteditable="false"]'))
        for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.textContent.trim() && ownText(node)) last = node
        if (!last) {
            const r = el.getBoundingClientRect()
            return { x: r.left + 4, y: r.top + r.height / 2 }
        }
        const range = document.createRange()
        range.setStart(last, Math.max(0, last.length - 1))
        range.setEnd(last, last.length)
        const rects = range.getClientRects()
        const end = rects[rects.length - 1]
        // The line's start: the leftmost rect of the text on that line.
        const all = document.createRange()
        all.selectNodeContents(el)
        const onLine = [...all.getClientRects()].filter((r) => Math.abs(r.top - end.top) < 2 && r.width > 0)
        const left = Math.min(...onLine.map((r) => r.left), end.left)
        return { x: left + 2, y: end.top + end.height / 2 }
    })
}

// ------------------------------------------------------------------------------
// `t`
// ------------------------------------------------------------------------------

/** The `t` a scenario runs with (run.mjs makes one per scenario). */
export function makeT({ browserName, url, dir, engine, dark = false }) {
    const contexts = []
    const pages = new Map()
    let n = 0
    let step = null
    const t = {
        browser: browserName,
        url,
        failures: [],
        steps: [],
        lines: [],
        shotFiles: [],
        consoleErrors: [],

        /** The host: the demo on `?ws` (its vault, `sharing.md`). */
        host: () => open('host', `${url}?ws`, true),
        /** The peer: `?join&ws`, an empty vault to open a link in. */
        peer: () => open('peer', `${url}?join&ws`, false),

        /** A named step: shots and failures after it carry its name. */
        step(name) {
            step = name
            t.steps.push(name)
            t.log(`— ${name}`)
        },
        log(...parts) {
            const line = parts.map(String).join(' ')
            t.lines.push(line)
            if (process.env.SCENARIO_VERBOSE) console.log(`    ${line}`)
        },
        /** A screenshot, numbered in order, named by the side and `name`. */
        async shot(page, name) {
            n += 1
            const side = pages.get(page) ?? 'page'
            const file = path.join(dir, `${String(n).padStart(2, '0')}-${side}-${name.replace(/[^\w.-]+/g, '-')}.png`)
            await page.screenshot({ path: file })
            t.shotFiles.push(file)
            return file
        },
        /** Both sides, one shot each. */
        async shots(name) {
            for (const [page] of pages) await t.shot(page, name)
        },
        /** An assertion that records and goes on, so later steps still
         *  show what they show; the scenario fails at the end. */
        expect(cond, message) {
            if (!cond) {
                t.failures.push({ step, message })
                t.log(`✗ ${message}`)
            }
            return !!cond
        },
        eq(actual, expected, message) {
            const same = JSON.stringify(actual) === JSON.stringify(expected)
            return t.expect(same, same ? message : `${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
        },
        /** Wait for `fn(page)` within `ms`; on timeout an assertion fails
         *  (recorded, the scenario goes on) and the last value is returned. */
        async within(page, fn, ms, message) {
            try {
                return await waitFor(page, fn, ms, message)
            } catch {
                t.expect(false, `${message} (not within ${ms} ms)`)
                return null
            }
        },
        /** Another context (a third person, a host of the scenario's own),
         *  made and ended by the runner: a scenario never closes a context
         *  or a browser (the runner shares them). */
        async newContext() {
            const context = await engine.newPeer()
            contexts.push(context)
            return context
        },
        /** A person leaves: their page closed (their context stays the
         *  runner's, ended with the scenario). */
        async leave(page) {
            if (page && !page.isClosed()) await page.close().catch(() => {})
        },
        async lastShots() {
            for (const [page] of pages) if (!page.isClosed()) await t.shot(page, 'last')
        },
        async close() {
            for (const context of contexts) await context.close().catch(() => {})
        },
    }

    async function open(side, address, isHost) {
        for (const [page, name] of pages) if (name === side) return page
        const context = await (isHost ? engine.newHost() : engine.newPeer())
        contexts.push(context)
        // The demo's seed files written afresh on each load (a persistent
        // Firefox profile keeps what earlier runs typed into `sharing.md`).
        await context.addInitScript(() => localStorage.removeItem('ezco-demo-seeds'))
        const page = await context.newPage()
        pages.set(page, side)
        page.on('pageerror', (e) => t.consoleErrors.push(`${side} page error: ${e.message}`))
        page.on('console', (m) => {
            if (m.type() === 'error') t.consoleErrors.push(`${side} console.error: ${m.text().slice(0, 400)}`)
        })
        const t0 = Date.now()
        await page.goto(address, { waitUntil: 'domcontentloaded' })
        // The host's note has text; the peer's empty vault has none.
        await page.waitForFunction(
            (host) => !!window.editor && !!document.querySelector('.ezco-mde-body') && (!host || window.editor.getText().length > 0),
            isHost,
            { timeout: 400_000 },
        )
        // Dark, by the title bar's toggle as a person picks it (Firefox
        // ignores Playwright's emulated colour scheme here).
        if (dark) await page.locator('.theme-toggle button[aria-label="Dark"]').click()
        // Fonts and the first layout.
        await page.waitForTimeout(500)
        t.log(`${side} open in ${Date.now() - t0} ms (${address})`)
        return page
    }

    return t
}

// ------------------------------------------------------------------------------
// The common opening: shared and joined
// ------------------------------------------------------------------------------

/**
 * The host shares its note with `rights`, the peer joins by the title bar,
 * with a shot of both sides after each. Hard failures only (a later step
 * cannot run without them); what the scenario is about is asserted by it.
 */
export async function sharedPair(t, rights) {
    const host = await t.host()
    const peer = await t.peer()
    t.step('opened')
    await t.shots('opened')
    t.step(`host shares, ${rights}`)
    const link = await shareNote(host, rights)
    t.log(`link ${link}`)
    t.expect(/[#&]peer=ws:/.test(link), 'the link names the host by its ws address')
    await t.shots('shared')
    await host.keyboard.press('Escape')
    t.step('peer pastes the link into the title bar')
    const how = await joinByToolbar(peer, link)
    t.log(`the link went in by ${how}`)
    await t.shots('joined')
    return { host, peer, link, how }
}

/** A sentence no earlier run typed. */
export const sentence = (who) => ` ${who} wrote this ${Math.random().toString(36).slice(2, 7)}.`
