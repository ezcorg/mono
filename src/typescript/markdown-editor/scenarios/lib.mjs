// SPDX-License-Identifier: AGPL-3.0-only
// ==============================================================================
// The scenarios' `t`, and helpers that act as a person does
// ==============================================================================
//
// Every helper drives the UI with real input: keys pressed, text typed,
// clicks at the place a person would click, a paste from the clipboard.
// `window.editor` is read to *assert* (the text, the Markdown, a state
// the eye reads off the screen), never to act.

import fs from 'node:fs'
import path from 'node:path'

// ------------------------------------------------------------------------------
// Waiting and reading
// ------------------------------------------------------------------------------

/** One poll's interval in `waitFor`: the condition is asked again after
 *  it, so no wait is longer than the condition takes. */
const POLL_MS = 25
const tick = () => new Promise((resolve) => setTimeout(resolve, POLL_MS))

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
        await tick()
    }
}

// ------------------------------------------------------------------------------
// The editor's test surface (src/lib/editor/testing.ts)
// ------------------------------------------------------------------------------

/** What the page's editor says of itself (`editor.storage.testing.state()`):
 *  the file and its saves, the live session, the share, what is busy. */
export const stateOf = (page) => page.evaluate(() => window.editor?.storage.testing?.state() ?? null)

/** Until the page's editor is idle: nothing loading, saving, waiting to be
 *  sent or applied (`whenIdle`). Throws after `ms`, naming what was busy. */
export async function idle(page, ms = 10_000) {
    await page.waitForFunction(() => !!window.editor?.storage.testing, null, { timeout: ms })
    await page.evaluate((timeout) => window.editor.storage.testing.whenIdle({ timeout }), ms)
}

/**
 * Until every page is idle and the live ones are ready and hold the same
 * changes (each session's count of changes applied and held as
 * suggestions): whatever
 * one side typed has reached the others and is drawn there. The condition
 * to wait for before asserting that something did *not* arrive.
 */
export async function settled(pages, ms = 10_000) {
    let last = null
    await waitFor(
        pages[0],
        async () => {
            const states = await Promise.all(pages.filter((p) => !p.isClosed()).map(stateOf))
            last = states
            if (states.some((s) => !s || s.busy.length)) return false
            // Every live side ready too: a side whose session has not its
            // document yet (a joiner's start) is not in step, though its
            // count of changes (none) may match nobody's or anybody's.
            const live = states.filter((s) => s.live?.on)
            return live.every((s) => s.live.ready && s.live.changes === live[0].live.changes)
        },
        ms,
        'the pages to settle',
    ).catch((error) => {
        const busy = (last ?? []).map((s) => (s ? `${s.file.path ?? '-'}: busy [${s.busy.join(', ')}] changes ${s.live?.changes ?? '-'}${s.live?.on && !s.live.ready ? ' (live, not ready)' : ''}` : 'no editor')).join('; ')
        throw new Error(`${error.message}: ${busy}`)
    })
}

/** Until the page's suggestion menu (the `/` menu, the wikilink menu)
 *  shows, with its selected row's title holding `label` when given. */
export const menuShown = (page, label = null, ms = 5000) =>
    waitFor(
        page,
        () =>
            page.evaluate(
                // With a label: the *selected* row is it, so Enter takes it
                // (a menu still showing what it showed for fewer keys has
                // another row selected).
                (want) => [...document.querySelectorAll('.ezco-mde-slash-menu:not(.ezco-mde-callout-menu)')].some((menu) => menu.getBoundingClientRect().height > 0 && (!want || (menu.querySelector('[aria-selected="true"] .ezco-mde-slash-item-title')?.textContent ?? '').toLowerCase().includes(want.toLowerCase()))),
                label,
            ),
        ms,
        `the menu${label ? ` with "${label}"` : ''}`,
    )

/** Until the page's suggestion menus are all gone. */
export const menuGone = (page, ms = 5000) =>
    waitFor(page, () => page.evaluate(() => ![...document.querySelectorAll('.ezco-mde-slash-menu:not(.ezco-mde-callout-menu)')].some((menu) => menu.getBoundingClientRect().height > 0)), ms, 'the menu to close')

/** Until the title bar's list answers what the field says: no search
 *  under way, and the list last drawn for the field's text (the test
 *  surface's `toolbar`, from codeblock's `data-searching`/`data-answered`).
 *  The wait before reading rows that may rightly be none. */
export const answered = (page, ms = 10_000) =>
    waitFor(page, async () => {
        const bar = (await stateOf(page))?.toolbar
        return !!bar && !bar.searching && bar.answered === bar.query
    }, ms, 'the title bar’s list to answer the field')

/** Until the focused toolbar field's list (a code block's, or the title
 *  bar's) answers what the field says (codeblock's data-searching and
 *  data-answered on its panel). */
export const focusedFieldAnswered = (page, ms = 5000) =>
    waitFor(page, () => page.evaluate(() => {
        const input = document.activeElement
        const panel = input?.closest?.('.cm-toolbar-panel')
        return !!panel && panel.dataset.searching !== 'true' && panel.dataset.answered === input.value
    }), ms, 'the field’s list to answer what it says')

/** Until the title bar's dropdown shows a row whose label has `text`. */
export const rowShown = (page, text, ms = 5000) =>
    waitFor(page, () => page.evaluate((n) => [...document.querySelectorAll('.cm-search-result-label')].some((row) => row.textContent?.includes(n) && row.getBoundingClientRect().height > 0), text), ms, `the row "${text}"`)

/** Until the open file is `name` (by its path's end), loaded and idle. */
export async function fileOpen(page, name, ms = 10_000) {
    await waitFor(page, async () => {
        const s = await stateOf(page)
        return s && !s.file.loading && (s.file.path ?? '').endsWith(name)
    }, ms, `${name} open`)
    await idle(page, ms)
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
        // The drawing's own text, without the controls inside a block or
        // another person's caret and name (which split a word in two).
        const copy = el.cloneNode(true)
        copy.querySelectorAll('.ezco-mde-suggestion-controls, .ezco-mde-presence, [contenteditable="false"]').forEach((c) => c.remove())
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
        // In the note's first block of text, not the body's top corner: that
        // is the hidden front matter's handle since chrome-2 (a Tab stop of
        // its own, which the palette's key does not reach from).
        const text = page.locator('.ezco-mde-body:visible > :is(p, h1, h2, h3, h4, h5, h6)').filter({ hasText: /\S/ }).first()
        if (await text.count()) await text.click({ position: { x: 2, y: 4 } })
        else await page.locator('.ezco-mde-body:visible').first().click({ position: { x: 40, y: 20 } })
        await waitFor(page, noteFocused, 3000, 'the note to take the focus')
    }
    await page.keyboard.press(engineOf(page) === 'firefox' ? 'Control+Alt+KeyP' : 'Control+Shift+KeyP')
    await waitFor(page, () => page.evaluate(() => document.activeElement?.classList.contains('cm-toolbar-input')), 3000, 'the palette field to take the focus')
}

/** In the palette: type `name`, wait for its row, Enter. */
export async function runCommand(page, name) {
    await openPalette(page)
    await typeKeys(page, name)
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
    // Live by default once the link is made: the input is held until the
    // session is ready (about a second), and a key pressed meanwhile,
    // even on the chrome, is kept for the note (filesystem.ts's
    // switchGuard). A person's next key comes after; so does the
    // scenario's.
    await idle(page)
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
    await typeKeys(page, name)
    await waitFor(page, () => page.evaluate((n) => [...document.querySelectorAll('.cm-search-result-label')].some((row) => row.textContent?.includes(n)), name), 5000, `a row for ${name}`)
    await page.keyboard.press('Enter')
}

/** Until the editor has read the caret the browser placed (a click, a
 *  caret key): Chromium tells ProseMirror by `selectionchange` a task
 *  later, and a key pressed before then acts at the old place. Read: the
 *  DOM selection's focus, as a document position, is the state's head. */
export const selectionRead = (page, ms = 3000) =>
    waitFor(
        page,
        () =>
            page.evaluate(() => {
                const view = window.editor.view
                const sel = document.getSelection()
                if (!view.hasFocus() || !sel?.focusNode || !view.dom.contains(sel.focusNode)) return true
                // The DOM selection ProseMirror last read (its observer's
                // record) is the browser's now: read. (Comparing positions
                // failed where the caret stands in text the note hides, the
                // front matter's in Firefox.)
                const seen = view.domObserver?.currentSelection
                if (seen && 'focusNode' in seen) return seen.focusNode === sel.focusNode && seen.focusOffset === sel.focusOffset && seen.anchorNode === sel.anchorNode && seen.anchorOffset === sel.anchorOffset
                try {
                    return view.posAtDOM(sel.focusNode, sel.focusOffset) === view.state.selection.head
                } catch {
                    return true
                }
            }),
        ms,
        'the editor to read the caret',
    )

/** Two animation frames: whatever the last state change draws is drawn. */
export const frames = (page) => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))

/** After a key or a click: the editor has read the caret (`selectionRead`)
 *  and drawn what the input did (two frames). */
export async function drawn(page) {
    await selectionRead(page)
    await frames(page)
}

/** Until nothing in `selector`'s last match is animating (a menu opening). */
export const stillOf = (page, selector, ms = 3000) =>
    waitFor(page, () => page.evaluate((sel) => {
        const el = [...document.querySelectorAll(sel)].pop()
        return !!el && el.getAnimations({ subtree: true }).every((a) => a.playState !== 'running')
    }, selector), ms, `${selector} to stand still`)

/**
 * A click at (x, y) in the note as a hand makes it, without a hand's pace:
 * the button pressed, until the browser has put its selection there (the
 * press's effect: a press released in the same instant was lost in
 * Chromium, which then sent no selectionchange), released, and until the
 * editor has read the caret (`selectionRead`). Where the press puts no
 * selection (a button, a widget), released once the press is seen.
 */
export async function clickAt(page, x, y) {
    await page.mouse.move(x, y)
    const before = await page.evaluate(() => {
        window.__pressed = false
        const pressed = () => (window.__pressed = true)
        addEventListener('pointerdown', pressed, { once: true, capture: true })
        addEventListener('mousedown', pressed, { once: true, capture: true })
        const s = document.getSelection()
        return s?.focusNode ? [s.focusOffset, s.focusNode.textContent?.slice(0, 40)] : null
    })
    await page.mouse.down()
    await waitFor(page, () => page.evaluate(() => window.__pressed), 3000, 'the press')
    await frames(page)
    void before
    await page.mouse.up()
    await selectionRead(page)
}

/** `clickAt` the middle of `locator`'s box (scrolled into view first). */
export async function clickOn(page, locator) {
    await locator.scrollIntoViewIfNeeded()
    const box = await locator.boundingBox()
    await clickAt(page, box.x + box.width / 2, box.y + box.height / 2)
}

/**
 * Type `text` one key at a time, each once the one before is handled and
 * drawn (`drawn`: the editor has read the caret, two frames have painted):
 * what each key does (an input rule, a menu opening and filtering, a live
 * change) is done before the next, as the browser's own loop does it,
 * without a person's pace (operator message m12). `keyboard.type` with no
 * wait sent the keys inside one frame, ahead of the editor's reactions to
 * them (the slash menu, a fence's field, the front matter).
 */
export async function typeKeys(page, text) {
    for (const ch of text) {
        await page.keyboard.type(ch)
        await drawn(page)
    }
}

/** A slash command where the caret is: `/name` typed, the menu offering
 *  it, Enter, the menu gone. */
export async function slash(page, name, { label = name } = {}) {
    await typeKeys(page, `/${name}`)
    await menuShown(page, label)
    await page.keyboard.press('Enter')
    await menuGone(page)
}

/** `/embed` where the caret is, `url` typed into its prompt, Enter: until
 *  the prompt is gone (the embed put into the note). */
export async function slashEmbed(page, url) {
    await slash(page, 'embed')
    await waitFor(page, () => page.evaluate(() => !!document.activeElement?.closest('.ezco-mde-embed-prompt')), 5000, 'the embed prompt to take the focus')
    await typeKeys(page, url)
    await page.keyboard.press('Enter')
    await waitFor(page, () => page.evaluate(() => !document.querySelector('.ezco-mde-embed-prompt')), 5000, 'the embed prompt to close')
}

/** A real paste of `text` into the note: the page writes its clipboard
 *  (granted in Chromium, allowed after a click in Firefox), then Ctrl+V;
 *  until the note has changed and the editor is idle. */
export async function pasteIntoNote(page, text) {
    const before = await page.evaluate(() => window.editor.state.doc.content.size)
    const ok = await page.evaluate((t) => navigator.clipboard.writeText(t).then(() => true, (e) => String(e)), text)
    if (ok !== true) throw new Error(`the clipboard refused the text: ${ok}`)
    await page.keyboard.press('Control+KeyV')
    await waitFor(page, () => page.evaluate((n) => window.editor.state.doc.content.size !== n, before), 5000, 'the paste to arrive in the note')
    await idle(page)
}

/** Click into `locator`'s last line, End, and type `text` (keys one after
 *  another, no person's pace: m12); until the editor has read and drawn
 *  what was typed. */
export async function typeAt(page, locator, text) {
    // At the start of its last line's text, then End: another person's
    // caret label can stand over a line's end (its tag above its line) and
    // take a click there, which then typed on the wrong line. The block
    // may be drawn again between finding it and measuring it (a change
    // arriving, the note's first redraws): found again then.
    let at = null
    for (let tries = 0; !at; tries++) {
        try {
            await locator.scrollIntoViewIfNeeded()
            at = await lastLineStartOf(locator)
        } catch (error) {
            if (tries >= 4 || !/not attached|detached/i.test(String(error?.message))) throw error
            await frames(page)
        }
    }
    // Until the line stands still: a block above it can still grow a moment
    // after the scroll (in Firefox, a paragraph near test.md's top grows
    // from one line to about 130 px after a scroll to the end; SESSION.md),
    // and a click measured before that lands lines above the block.
    for (let tries = 0; tries < 10; tries++) {
        await frames(page)
        await locator.scrollIntoViewIfNeeded()
        const again = await lastLineStartOf(locator)
        if (again.x === at.x && again.y === at.y) break
        at = again
    }
    const { x, y } = at
    // Held as a hand holds it: a press released in the same instant with
    // End right after it is lost in Chromium (no selectionchange; the focus
    // stream's SESSION.md note), and the caret stays where the load put it.
    await clickAt(page, x, y)
    // The click's caret read by the editor before End (Chromium reads it a
    // task later; an End before that acts on the old caret).
    await selectionRead(page)
    await page.keyboard.press('End')
    await selectionRead(page)
    await typeKeys(page, text)
    await drawn(page)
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

/** The demo's query for a side: `base` (`?ws`, `?join&ws`) and the timing
 *  windows the scenario runs with (`?timing=fast` unless it asks for the
 *  real ones: `timing: 'real'`, a slow scenario's). */
export const queryOf = (base, timing) => (timing === 'real' ? base : `${base}${base.includes('?') ? '&' : '?'}timing=${timing}`)

// ------------------------------------------------------------------------------
// The pages the scenarios were written against (mission 10, item 5)
// ------------------------------------------------------------------------------
//
// Since mission 10 the demo's plain URL is a workspace whose editors share
// (`src/demo/sharing.ts`, `demoMode`); before, it was one editor with no
// sharing, `?tabs` a workspace with none, and `?ws` one editor on the
// relay. The scenarios (some 285 per engine) were written against those
// pages and are about the editor, not about the demo's defaults. So the
// address a scenario asks for is *pinned* to the page it always meant, by
// the demo's own off switches:
//
//   ''            ->  ?notabs&nopeer     the single editor, no sharing
//   ?tabs         ->  ?tabs&nopeer       the workspace, no sharing
//   ?ws, ?iroh    ->  ?ws&notabs         the single editor on that transport
//   ?peer, ?join  ->  as asked           (single editors by what they are)
//
// `t.address(query)` pins; a scenario that opened the bare address
// (`page.goto(t.url)`) opens `t.plain`, and one that builds its own
// address from `t.url` pins its query itself (`storage.scenario.mjs`).
//
// A scenario about the defaults themselves says `?defaults` (`DEFAULTS`,
// a flag the demo does not read): its query is left as written.

/** The query of a scenario that means the demo's own defaults. */
export const DEFAULTS = '?defaults'

/** `base` with the off switches that make it the page it was before the
 *  demo's defaults changed (see above); as written with `?defaults`. */
export function pinned(base) {
    const params = new URLSearchParams(base.replace(/^\?/, ''))
    if (params.has('defaults')) return base
    const add = []
    // `?peer` and `?join` are single editors whatever else is said.
    if (!params.has('tabs') && !params.has('notabs') && !params.has('peer') && !params.has('join')) add.push('notabs')
    if (!['peer', 'iroh', 'ws', 'join', 'nopeer'].some((flag) => params.has(flag))) add.push('nopeer')
    return add.length ? `${base}${base.includes('?') ? '&' : '?'}${add.join('&')}` : base
}

/**
 * Open the demo at `address` in a new page of `context`, and wait until it
 * is ready for a person: the editor made, the host's note shown (`withText`),
 * the fonts loaded, and the editor idle (its settings read, its file loaded,
 * a kept share reopened). No time is waited out.
 */
export async function openPage(context, address, { withText = false, dark = false, timeout = 60_000, onPage = null } = {}) {
    const page = await context.newPage()
    onPage?.(page)
    await page.goto(address, { waitUntil: 'domcontentloaded' })
    await ready(page, { withText, timeout })
    // Dark, by the app's menu as a person picks it (Firefox ignores
    // Playwright's emulated colour scheme here).
    if (dark) await chooseTheme(page, 'Dark')
    return page
}

/**
 * The theme chosen as a person chooses it (mission 10, item 1: the title
 * bar's toggle is the app's menu now): the chevron at the title bar's end
 * pressed, `Light`, `Dark` or `Auto` pressed in the menu's Theme row, the
 * menu (which a theme leaves open) put away, and the page painted so.
 */
export async function chooseTheme(page, which) {
    await page.locator('.ezco-mde-app-menu-button').first().click()
    await page.locator(`.ezco-mde-app-menu .ezco-mde-segment[aria-label="${which}"]`).click()
    await page.keyboard.press('Escape')
    await page.locator('.ezco-mde-app-menu').waitFor({ state: 'detached', timeout: 5000 })
    if (which !== 'Auto') await page.waitForFunction((theme) => document.documentElement.getAttribute('data-theme') === theme, which.toLowerCase(), { timeout: 5000 })
}

/** After a load or a reload: until the editor is there (with text, for a
 *  host's note), the fonts are in, the layout done and the editor idle. */
export async function ready(page, { withText = false, timeout = 60_000 } = {}) {
    await page.waitForFunction(
        (host) => !!window.editor && !!window.editor.storage.testing && !!document.querySelector('.ezco-mde-body') && (!host || window.editor.getText().length > 0),
        withText,
        { timeout },
    )
    // The fonts and the first layout: what the 500 ms wait after open stood
    // for, as conditions (the fonts' promise, two frames for the layout).
    await page.evaluate(() => document.fonts.ready.then(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))))
    await idle(page, timeout)
}

/** The `t` a scenario runs with (run.mjs makes one per scenario). */
export function makeT({ browserName, url, dir, browser, dark = false, acceptance = false, timing = 'fast' }) {
    const contexts = []
    const pages = new Map()
    let n = 0
    let step = null
    const t = {
        browser: browserName,
        /** The dev server's address (the base for the demo's own files:
         *  `new URL('snapshot.bin', t.url)`). Not a page to open: the plain
         *  URL is the demo's new default; `t.plain` is the page the
         *  scenarios mean, and `t.address(query)` any other. */
        url,
        /** The demo's plain page as the scenarios mean it (`pinned`): the
         *  single editor, no sharing; with no timing flag, as a page opened
         *  by the bare address always was. */
        plain: `${url}${pinned('')}`,
        /** This scenario's output directory (`<out>/<browser>/<name>`). */
        dir,
        timing,
        acceptance,
        failures: [],
        steps: [],
        lines: [],
        shotFiles: [],
        consoleErrors: [],

        /** The host: the demo on `?ws` (its vault, `sharing.md`). */
        host: () => open('host', '?ws', true),
        /** The peer: `?join&ws`, an empty vault to open a link in. */
        peer: () => open('peer', '?join&ws', false),
        /** Another side named `side` (a third person, a second host): a
         *  context of its own on `query` (`?join&ws` by default). */
        side: (side, query = '?join&ws', { withText = !query.includes('join') } = {}) => open(side, query, withText),
        /** The URL of the demo with `base`'s query (pinned to the page the
         *  scenarios were written against, unless it says `?defaults`) and
         *  this scenario's timing. */
        address: (base) => `${url}${queryOf(pinned(base), timing)}`,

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
        /** A screenshot, numbered in order, named by the side and `name`:
         *  taken in `--acceptance` runs only (and `force`d by a failure's
         *  last shots). */
        async shot(page, name, { force = false } = {}) {
            if (!acceptance && !force) return null
            n += 1
            const side = pages.get(page) ?? 'page'
            const file = path.join(dir, `${String(n).padStart(2, '0')}-${side}-${name.replace(/[^\w.-]+/g, '-')}.png`)
            fs.mkdirSync(dir, { recursive: true })
            await page.screenshot({ path: file })
            t.shotFiles.push(file)
            return file
        },
        /** Every open side, one shot each (acceptance runs only). */
        async shots(name) {
            if (!acceptance) return
            for (const [page] of pages) if (!page.isClosed()) await t.shot(page, name)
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
        /** Until `pages` (every open side by default) are idle and in step
         *  (`settled`); a timeout is a recorded failure naming what was
         *  busy. The wait before asserting that something did not arrive. */
        async settled(list = [...pages.keys()], ms = 10_000) {
            try {
                await settled(list.filter((p) => p && !p.isClosed()), ms)
                return true
            } catch (error) {
                t.expect(false, error.message)
                return false
            }
        },
        /** Another context (a third person, a host of the scenario's own),
         *  made and ended by the runner: a scenario never closes a context
         *  or a browser (the runner shares them). */
        async newContext() {
            const context = await browser.newContext('other')
            contexts.push(context)
            return context
        },
        /** A page of `context` on the demo at `base` (`?ws`, `?join&ws`),
         *  with this scenario's timing, ready (`openPage`), named `side` in
         *  shots. */
        async openIn(context, base, side = 'other', { withText = !base.includes('join') } = {}) {
            await seedsAfresh(context)
            return openPage(context, t.address(base), { withText, dark, onPage: (page) => watch(page, side) })
        },
        /** A person leaves: their page closed (their context stays the
         *  runner's, ended with the scenario). */
        async leave(page) {
            if (page && !page.isClosed()) await page.close().catch(() => {})
        },
        async lastShots() {
            for (const [page] of pages) if (!page.isClosed()) await t.shot(page, 'last', { force: true })
        },
        async close() {
            for (const context of contexts) await context.close().catch(() => {})
        },
    }

    // The demo's seed files written afresh on each load, a reload's too
    // (README: a reload of the host's page shows `sharing.md` as seeded).
    async function seedsAfresh(context) {
        await context.addInitScript(() => localStorage.removeItem('ezco-demo-seeds'))
    }

    function watch(page, side) {
        pages.set(page, side)
        page.on('pageerror', (e) => t.consoleErrors.push(`${side} page error: ${e.message}`))
        page.on('console', (m) => {
            if (m.type() === 'error') t.consoleErrors.push(`${side} console.error: ${m.text().slice(0, 400)}`)
        })
    }

    async function open(side, base, withText) {
        for (const [page, name] of pages) if (name === side) return page
        const context = await browser.newContext(side)
        contexts.push(context)
        await seedsAfresh(context)
        const t0 = Date.now()
        const page = await openPage(context, t.address(base), { withText, dark, onPage: (p) => watch(p, side) })
        t.log(`${side} open in ${Date.now() - t0} ms (${t.address(base)})`)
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

/**
 * The dev server's preview of `url` (its `/__preview` route) asked for
 * from `page` until it answers with one, `tries` times at most: setup for a
 * scenario about a page whose card is fetched. A first, cold fetch through
 * this machine's proxy can outlast the route's own 8 s (the suite's load,
 * the proxy's DNS and TLS) and answer `null`: no card, though the editor
 * did everything right (accept-c-suggest-link-preview-ogp, the first run
 * in each browser). Each try is bounded by that timeout, none is a sleep.
 * Whether a preview came.
 */
export async function warmPreview(page, url, tries = 3) {
    for (let i = 0; i < tries; i++) {
        const preview = await page.evaluate((target) => fetch(`/__preview?url=${encodeURIComponent(target)}`).then((r) => r.json()).catch(() => null), url)
        if (preview?.title) return true
    }
    return false
}

/** A sentence no earlier run typed. */
export const sentence = (who) => ` ${who} wrote this ${Math.random().toString(36).slice(2, 7)}.`

// ------------------------------------------------------------------------------
// Layout shift: the note's column across transitions
// ------------------------------------------------------------------------------

/**
 * The note's column as drawn: the left edge and width of the shown
 * editor's `.ezco-mde-body-host` (the measure's box; in `?tabs`, the pane
 * that holds the focus, else the first shown), and whether it stands at
 * its max width (the measure), the case in which it must not move.
 */
export const columnOf = (page) =>
    page.evaluate(() => {
        const shown = [...document.querySelectorAll('.ezco-mde-body-host')].filter((h) => h.getBoundingClientRect().width > 0)
        const host = shown.find((h) => h.contains(document.activeElement)) ?? shown[0]
        if (!host) return null
        const r = host.getBoundingClientRect()
        const style = getComputedStyle(host)
        const inner = r.width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
        const max = parseFloat(style.maxWidth)
        return { left: Math.round(r.left * 10) / 10, width: Math.round(r.width * 10) / 10, atMax: Number.isFinite(max) && Math.abs(inner - max) < 1.5 }
    })

/**
 * The layout-shift check: for each transition of `table` (`{ name, act,
 * moves }`), the column is read before and after `act(page)` (which waits
 * for its own end on exposed state), and a move of its left edge or width
 * over `threshold` px fails, named, unless the row says it `moves` (and
 * why). Only where the column is at its max width before and after (a
 * narrower column follows the room it has): a transition where it is not
 * fails too, since the check would say nothing. Returns the rows measured.
 */
export async function layoutShifts(t, page, table, { threshold = 2 } = {}) {
    const rows = []
    for (const row of table) {
        t.step(`layout: ${row.name}`)
        await frames(page)
        const before = await columnOf(page)
        await row.act(page)
        await frames(page)
        const after = await columnOf(page)
        const dx = after && before ? Math.round((after.left - before.left) * 10) / 10 : NaN
        const dw = after && before ? Math.round((after.width - before.width) * 10) / 10 : NaN
        rows.push({ name: row.name, dx, dw, before, after })
        t.log(`  ${row.name}: left ${before?.left} → ${after?.left} (${dx}), width ${before?.width} → ${after?.width} (${dw})`)
        if (row.moves) continue
        t.expect(before?.atMax && after?.atMax, `${row.name}: the column at its max width before and after (${JSON.stringify([before, after])})`)
        t.expect(Math.abs(dx) <= threshold && Math.abs(dw) <= threshold, `${row.name}: the column moved ${dx} px, its width ${dw} px (over ${threshold})`)
    }
    return rows
}
