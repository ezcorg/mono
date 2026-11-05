// SPDX-License-Identifier: AGPL-3.0-only
// ==============================================================================
// Mission 4, stream peer-and-loading: several peers in one window, and a
// loading state while the vault is first prepared
// ==============================================================================
//
// 1. `?peer=3`: three editors in one page over the memory network, each its
//    own device, the first sharing its note and the others joined and live,
//    laid out with flex-wrap (three across at 1400, wrapping at 1000).
// 2. A fresh context's first open restores the demo's snapshot into the
//    browser's store; the title bar says so ("Preparing the vault…
//    120/240") while it lasts, then the note opens. A second open restores
//    nothing and says nothing.

import { clickOn, frames, idle, ready, sentence, stateOf, textOf, typeAt, waitFor } from './lib.mjs'

// ------------------------------------------------------------------------------
// The loading state
// ------------------------------------------------------------------------------

/** Every distinct text the title bar's progress line showed, frame by
 *  frame, from the page's first script on: what a person watching saw,
 *  however short the restore (Firefox's IndexedDB is quick). */
const recordProgress = () => {
    window.__progressSeen = []
    const look = () => {
        const line = document.querySelector('.cm-search-progress')
        if (line && line.getBoundingClientRect().height > 0 && window.__progressSeen.at(-1) !== line.textContent) window.__progressSeen.push(line.textContent)
        requestAnimationFrame(look)
    }
    requestAnimationFrame(look)
}

const progressSeen = (page) => page.evaluate(() => window.__progressSeen ?? [])

const loading = (dark) => ({
    name: `pl-restore-shows-progress-then-the-note${dark ? '-dark' : ''}`,
    tags: ['peer-and-loading', 'restore'],
    async run(t) {
        // A context of its own, fresh: its store holds nothing yet.
        const context = await t.newContext()
        await context.addInitScript(() => localStorage.removeItem('ezco-demo-seeds'))
        await context.addInitScript(recordProgress)
        const page = await context.newPage()
        await page.setViewportSize({ width: 1400, height: 900 })
        t.step('a fresh context opens the demo')
        await page.goto(t.address(''), { waitUntil: 'domcontentloaded' })
        if (dark) await page.locator('.theme-toggle button[aria-label="Dark"]').click()
        // The editor says the restore began (its count kept after the end).
        const began = await t.within(page, async () => (await stateOf(page))?.restore ?? null, 60_000, 'the editor to hear of the restore')
        t.log(`first count: ${JSON.stringify(began)}`)
        // A count past the first batch for the picture, if the restore lasts
        // that long (it does here, both engines: 14 counts in ~2 s).
        const mid = await t.within(page, async () => {
            const r = (await stateOf(page))?.restore
            return r && (!r.active || r.done > 0) ? r : null
        }, 60_000, 'the count to move or end')
        if (mid?.active && mid.drawn) await t.shot(page, `preparing-${t.browser}`)
        else t.log('the restore ended before a shot could be taken')
        await ready(page, { withText: true })
        const after = await stateOf(page)
        t.log(`last count: ${JSON.stringify(after.restore)}, store ${await page.evaluate(() => window.storageBackend)}, open in ${await page.evaluate(() => window.storageOpenMs)} ms`)
        await t.shot(page, `opened-${t.browser}`)

        const seen = await progressSeen(page)
        t.log(`seen: ${JSON.stringify(seen.slice(0, 4))} … ${seen.length} texts`)
        t.expect(seen.length > 0 && seen.every((text) => /^Preparing the vault… \d+\/\d+$/.test(text)), `the title bar said "Preparing the vault… n/total" (${JSON.stringify(seen.slice(0, 3))})`)
        t.expect(!!after.restore && after.restore.total > 100, `the snapshot's files counted (${after.restore?.total})`)
        t.expect(!!after.restore && after.restore.done === after.restore.total && !after.restore.active, 'the count came to the whole, and ended')
        t.expect(!after.busy.includes('restore'), 'not busy restoring once open')
        t.expect(await page.evaluate(() => !document.querySelector('.cm-search-progress')), 'the line gone once the note is open')
        t.expect((await textOf(page)).length > 100, 'the note shown')
        t.eq(after.file.path, 'test.md', 'the demo’s note open')

        t.step('a second open restores nothing and says nothing')
        await page.reload({ waitUntil: 'domcontentloaded' })
        await ready(page, { withText: true })
        await idle(page)
        t.eq((await stateOf(page)).restore, null, 'no restore said on the second open')
        t.eq(await progressSeen(page), [], 'no progress line drawn on the second open')
    },
})

// ------------------------------------------------------------------------------
// Several peers in one window
// ------------------------------------------------------------------------------

/** The page's editors, the host's first (`window.editors`, `?peer=N`). */
const editorsOf = (page) => page.evaluate(() => (window.editors ?? []).length)

/** Editor `i`'s test state. */
const stateAt = (page, i) => page.evaluate((n) => window.editors[n].storage.testing.state(), i)

/** The lib's helpers read `window.editor`; while a step acts in pane `i`
 *  they read that pane's editor (the demo's own code never reads it). */
const lookAt = (page, i) => page.evaluate((n) => (window.editor = window.editors[n]), i)

/** The windows, in the page's order: the host's, then each peer's. */
const windows = (page) => page.locator('.dev-panes > .mac-window')

/** Until every editor is idle, live, counts `people` and holds the same
 *  changes: what one typed has reached the others. */
async function roomSettled(page, people, ms = 30_000) {
    let last = null
    await waitFor(page, async () => {
        const n = await editorsOf(page)
        if (n < people) return false
        const states = await Promise.all(Array.from({ length: n }, (_, i) => stateAt(page, i)))
        last = states.map((s) => ({ busy: s.busy, live: s.live?.on, people: s.live?.people?.length, changes: s.live?.changes }))
        return states.every((s) => !s.busy.length && s.live?.on && s.live.people.filter((p) => !p.away).length >= people - 1) && states.every((s) => s.live.changes === states[0].live.changes)
    }, ms, `the ${people} editors to be live and in step`).catch((error) => {
        throw new Error(`${error.message}: ${JSON.stringify(last)}`)
    })
}

/** The others' carets drawn in window `i`'s note: name, and whether the
 *  bar has a box on screen. */
const caretsIn = (page, i) =>
    windows(page).nth(i).evaluate((win) =>
        [...win.querySelectorAll('.ezco-mde-body .ezco-mde-presence')].map((caret) => {
            const bar = caret.querySelector('.ezco-mde-presence-bar')
            const rect = bar?.getBoundingClientRect()
            return { key: caret.dataset.author ?? '', visible: !!rect && rect.height > 0 && getComputedStyle(bar).visibility !== 'hidden' }
        }),
    )

/** Each window's box. */
const boxes = (page) => windows(page).evaluateAll((all) => all.map((w) => {
    const r = w.getBoundingClientRect()
    return { left: Math.round(r.left), top: Math.round(r.top), width: Math.round(r.width), bottom: Math.round(r.bottom) }
}))

const peers = (dark) => ({
    name: `pl-peer-3-type-in-the-third${dark ? '-dark' : ''}`,
    tags: ['peer-and-loading', 'peer'],
    async run(t) {
        const context = await t.newContext()
        await context.addInitScript(() => localStorage.removeItem('ezco-demo-seeds'))
        const page = await context.newPage()
        // The page's errors in the log (a page of the scenario's own is not
        // the runner's to watch).
        page.on('pageerror', (e) => t.log(`page error: ${e.message} ${String(e.stack ?? '').slice(0, 600)}`))
        page.on('console', (m) => m.type() === 'error' && t.log(`console.error: ${m.text().slice(0, 600)}`))
        await page.setViewportSize({ width: 1400, height: 900 })
        t.step('?peer=3 opens three editors, the room made')
        await page.goto(t.address('?peer=3'), { waitUntil: 'domcontentloaded' })
        await ready(page, { withText: true })
        if (dark) await page.locator('.theme-toggle button[aria-label="Dark"]').click()
        t.eq(await windows(page).count(), 3, 'three windows')
        await roomSettled(page, 3)
        for (let i = 0; i < 3; i++) {
            const s = await stateAt(page, i)
            t.log(`editor ${i}: ${s.file.path} live ${s.live?.on} people ${JSON.stringify(s.live?.people ?? null)} share ${JSON.stringify(s.share && { role: s.share.role, peers: s.share.peers })}`)
            t.expect((await textOf(page)).length > 0, `editor ${i} shows the note`)
        }
        // Each window its own title bar: the field and the live status.
        const bars = await windows(page).evaluateAll((all) => all.map((w) => ({ field: w.querySelector('.cm-toolbar-input')?.value ?? null, status: w.querySelector('.ezco-mde-live-status:not([hidden])')?.getAttribute('title') ?? null })))
        t.log(`title bars: ${JSON.stringify(bars)}`)
        t.expect(bars.every((bar) => bar.field !== null), 'each window has its title bar’s field')
        t.expect(bars.every((bar) => !!bar.status), 'each window has its live status')
        // Each its own device: every editor hears the two others, by key.
        for (let i = 0; i < 3; i++) {
            const people = (await stateAt(page, i)).live?.people ?? []
            t.eq(new Set(people.filter((p) => !p.away).map((p) => p.key)).size, 2, `editor ${i} hears two other devices`)
        }

        t.step('the second peer places a caret, the third types')
        await lookAt(page, 1)
        await clickOn(page, windows(page).nth(1).locator('.ezco-mde-body p').first())
        await lookAt(page, 2)
        const words = sentence('third')
        await typeAt(page, windows(page).nth(2).locator('.ezco-mde-body p').filter({ hasText: /\S/ }).last(), words)
        await lookAt(page, 0)
        await roomSettled(page, 3)
        for (const i of [0, 1, 2]) {
            const text = await page.evaluate((n) => window.editors[n].getText(), i)
            t.eq(text.split(words.trim()).length - 1, 1, `the third’s words once in editor ${i}`)
        }
        const carets = await t.within(page, async () => {
            const drawn = (await caretsIn(page, 0)).filter((c) => c.visible)
            return new Set(drawn.map((c) => c.key)).size >= 2 ? drawn : null
        }, 10_000, 'two peers’ carets drawn in the first')
        t.log(`carets in the first: ${JSON.stringify(carets)}`)

        t.step('three across at 1400')
        await frames(page)
        let b = await boxes(page)
        t.log(`1400: ${JSON.stringify(b)}`)
        t.expect(b.every((box) => box.top === b[0].top), 'one row at 1400')
        t.expect(b.every((box) => box.width >= 400), 'each at least 400 wide')
        await t.shot(page, `peers-1400-${dark ? 'dark' : 'light'}-${t.browser}`)

        t.step('wrapped at 1000')
        await page.setViewportSize({ width: 1000, height: 1400 })
        await frames(page)
        b = await boxes(page)
        t.log(`1000: ${JSON.stringify(b)}`)
        t.expect(b[0].top === b[1].top && b[2].top > b[0].bottom, 'two on the first row, the third under them')
        t.expect(b[2].width > b[0].width, 'the third takes its row')
        await t.shot(page, `peers-1000-${dark ? 'dark' : 'light'}-${t.browser}`)
    },
})

/** `?peer=2`: the room of two, the bare `?peer`'s pair joined for the
 *  person; the peer types, the host sees it and the caret. */
const pair = {
    name: 'pl-peer-2-room-of-two',
    tags: ['peer-and-loading', 'peer'],
    async run(t) {
        const context = await t.newContext()
        await context.addInitScript(() => localStorage.removeItem('ezco-demo-seeds'))
        const page = await context.newPage()
        page.on('pageerror', (e) => t.log(`page error: ${e.message} ${String(e.stack ?? '').slice(0, 600)}`))
        await page.setViewportSize({ width: 1400, height: 900 })
        t.step('?peer=2 opens two editors, joined')
        await page.goto(t.address('?peer=2'), { waitUntil: 'domcontentloaded' })
        await ready(page, { withText: true })
        t.eq(await windows(page).count(), 2, 'two windows')
        await roomSettled(page, 2)
        t.step('the peer types')
        await lookAt(page, 1)
        const words = sentence('peer')
        await typeAt(page, windows(page).nth(1).locator('.ezco-mde-body p').filter({ hasText: /\S/ }).last(), words)
        await lookAt(page, 0)
        await roomSettled(page, 2)
        t.eq((await textOf(page)).split(words.trim()).length - 1, 1, 'the peer’s words once in the host')
        await t.within(page, async () => (await caretsIn(page, 0)).some((c) => c.visible), 10_000, 'the peer’s caret drawn in the host')
        await t.shot(page, `pair-${t.browser}`)
    },
}

/** A bare `?peer` is as it was: two windows, nothing shared until the
 *  person shares (the sharing note's walkthrough). */
const bare = {
    name: 'pl-peer-bare-is-the-walkthrough',
    tags: ['peer-and-loading', 'peer'],
    async run(t) {
        const context = await t.newContext()
        await context.addInitScript(() => localStorage.removeItem('ezco-demo-seeds'))
        const page = await context.newPage()
        await page.setViewportSize({ width: 1400, height: 900 })
        await page.goto(t.address('?peer'), { waitUntil: 'domcontentloaded' })
        await ready(page, { withText: true })
        await waitFor(page, async () => (await editorsOf(page)) === 2, 10_000, 'the peer made')
        t.eq(await windows(page).count(), 2, 'two windows')
        t.eq(await page.locator('.dev-peer-close').allTextContents(), ['Peer ×'], 'the peer’s window named as before')
        await idle(page)
        t.eq((await stateOf(page)).share, null, 'nothing shared by the page')
        t.eq(await page.evaluate(() => window.peer.storage.testing.state().file.path), null, 'the peer has no note until it opens a link')
    },
}

export const scenarios = [loading(false), loading(true), peers(false), peers(true), pair, bare]

// ------------------------------------------------------------------------------
// Critic cases
// ------------------------------------------------------------------------------

/** Counts the page's Automerge instantiations: every wasm instance whose
 *  exports hold Automerge's finalizer. A second one replaces the first
 *  under the documents already made against it ("Module terminated"). */
const countAutomerge = () => {
    window.__automergeInstances = 0
    const isAutomerge = (result) => {
        const instance = result?.instance ?? result
        if (instance?.exports && Object.keys(instance.exports).some((name) => name.includes('automerge_free'))) window.__automergeInstances++
        return result
    }
    for (const name of ['instantiate', 'instantiateStreaming']) {
        const original = WebAssembly[name]
        WebAssembly[name] = (...args) => original.apply(WebAssembly, args).then(isAutomerge)
    }
}

/** `initLive`'s fix: the editors of a `?peer=3` room start their sessions
 *  at once; Automerge's wasm must be instantiated once for the page. On the
 *  base each editor instantiated it (and about one Firefox run in two
 *  ended in "Module terminated"); the matrix's room cases show that only
 *  as a flake, this counts it. */
const automergeOnce = {
    name: 'pl-crit-automerge-instantiated-once',
    tags: ['peer-and-loading', 'peer'],
    async run(t) {
        const context = await t.newContext()
        await context.addInitScript(() => localStorage.removeItem('ezco-demo-seeds'))
        await context.addInitScript(countAutomerge)
        const page = await context.newPage()
        await page.setViewportSize({ width: 1400, height: 900 })
        await page.goto(t.address('?peer=3'), { waitUntil: 'domcontentloaded' })
        await ready(page, { withText: true })
        await roomSettled(page, 3)
        t.eq(await page.evaluate(() => window.__automergeInstances), 1, 'Automerge instantiated once for the three editors')
    },
}

/** The editor now stands over a vault not open yet (`deferredVfs`) for
 *  the restore's seconds (minutes in Firefox's OPFS), focused and
 *  editable. What a person types then must not vanish when the note
 *  loads over it: either the note is not editable until it is there, or
 *  the words are kept. */
const typedWhilePreparing = {
    name: 'pl-crit-typed-while-preparing-is-not-lost',
    tags: ['peer-and-loading', 'restore'],
    async run(t) {
        const context = await t.newContext()
        await context.addInitScript(() => localStorage.removeItem('ezco-demo-seeds'))
        const page = await context.newPage()
        await page.setViewportSize({ width: 1400, height: 900 })
        await page.goto(t.address(''), { waitUntil: 'domcontentloaded' })
        await t.within(page, async () => ((await stateOf(page))?.restore?.active ? true : null), 60_000, 'the restore under way')
        await page.locator('.ezco-mde-body').first().click()
        // The click into the note leaves the count up (fix round).
        const lineAfterClick = await page.evaluate(() => ({ drawn: !!document.querySelector('.cm-search-progress'), active: window.editor.storage.testing.state().restore.active }))
        if (lineAfterClick.active) t.expect(lineAfterClick.drawn, 'a click into the note while preparing leaves the progress line up')
        await page.keyboard.type('Typed while preparing. ')
        const typed = await page.evaluate(() => ({ text: window.editor.getText(), preparing: window.editor.storage.testing.state().restore.active }))
        t.log(`while preparing (${typed.preparing}): ${JSON.stringify(typed.text.slice(0, 60))}`)
        await ready(page, { withText: true })
        await idle(page)
        const after = await page.evaluate(() => window.editor.getText())
        t.log(`after the load: ${JSON.stringify(after.slice(0, 80))}`)
        // Held while the note loads (fix round): typed into it once it is
        // there, once.
        t.eq(after.split('Typed while preparing.').length - 1, 1, 'what was typed while the vault was prepared is in the loaded note, once')
        t.expect(after.length > 100, 'the note loaded under it')
    },
}

scenarios.push(automergeOnce, typedWhilePreparing)

// ==============================================================================
// Acceptance pass (2026-11-04): the items taken verbatim, then at most three
// neighbours each, by someone who has not read the stream's code
// ==============================================================================

/** A fresh context on the demo's own origin, the seeds written afresh,
 *  its errors logged. */
async function freshPage(t, width = 1400, height = 900, { record = false } = {}) {
    const context = await t.newContext()
    await context.addInitScript(() => localStorage.removeItem('ezco-demo-seeds'))
    if (record) await context.addInitScript(recordProgress)
    const page = await context.newPage()
    page.on('pageerror', (e) => t.log(`page error: ${e.message}`))
    page.on('console', (m) => m.type() === 'error' && t.log(`console.error: ${m.text().slice(0, 300)}`))
    await page.setViewportSize({ width, height })
    return { context, page }
}

/** Window `i`'s drawn carets as the editor reports them (`drawnCarets`),
 *  with the window's box: each bar must stand inside its own window and
 *  on the character it follows (`rect.left` against `charX`). */
async function caretsDrawnIn(page, i) {
    const state = await stateAt(page, i)
    const box = await windows(page).nth(i).boundingBox()
    return (state.live?.drawnCarets ?? []).map((c) => ({
        key: c.key ?? c.author ?? c.name,
        left: c.rect ? Math.round(c.rect.left ?? c.rect.x) : null,
        top: c.rect ? Math.round(c.rect.top ?? c.rect.y) : null,
        charX: c.charX == null ? null : Math.round(c.charX),
        inside: !!c.rect && (c.rect.left ?? c.rect.x) >= box.x - 1 && (c.rect.left ?? c.rect.x) <= box.x + box.width + 1 && (c.rect.top ?? c.rect.y) >= box.y - 1 && (c.rect.top ?? c.rect.y) <= box.y + box.height + 1,
    }))
}

/** In every window, the two others' carets drawn, inside the window, on
 *  their character. */
async function caretsRight(t, page, n, where, { placed = true } = {}) {
    for (let i = 0; i < n; i++) {
        const drawn = await t.within(page, async () => {
            const d = await caretsDrawnIn(page, i)
            return new Set(d.map((c) => c.key)).size >= n - 1 ? d : null
        }, 10_000, `${where}: window ${i} draws the ${n - 1} others' carets`)
        t.log(`${where} window ${i} carets: ${JSON.stringify(drawn)}`)
        // With six windows most carets stand on lines scrolled out of their
        // window's own scroller: only that each is drawn is asserted there.
        if (!drawn || !placed) continue
        t.expect(drawn.every((c) => c.inside), `${where}: window ${i}'s carets inside its window`)
        t.expect(drawn.every((c) => c.charX == null || Math.abs(c.left - c.charX) <= 3), `${where}: window ${i}'s carets on their characters`)
    }
}

/** Type `words` at the end of window `i`'s last paragraph, real keys. */
async function typeInWindow(page, i, words) {
    await lookAt(page, i)
    await typeAt(page, windows(page).nth(i).locator('.ezco-mde-body p').filter({ hasText: /\S/ }).last(), words)
    await lookAt(page, 0)
}

async function onceInEach(t, page, n, words, where) {
    for (let i = 0; i < n; i++) {
        const text = await page.evaluate((k) => window.editors[k].getText(), i)
        t.eq(text.split(words.trim()).length - 1, 1, `${where}: the words once in editor ${i}`)
    }
}

// ------------------------------------------------------------------------------
// Item 1: `?peer=3`, 1400 and 1000 wide, typing in each, the carets
// ------------------------------------------------------------------------------

const acceptPeer3 = {
    name: 'accept-pl-peer3-type-in-each',
    tags: ['peer-and-loading', 'peer', 'acceptance'],
    async run(t) {
        const { page } = await freshPage(t, 1400, 900)
        t.step('?peer=3 at 1400')
        await page.goto(t.address('?peer=3'), { waitUntil: 'domcontentloaded' })
        await ready(page, { withText: true })
        t.eq(await windows(page).count(), 3, 'three windows')
        await roomSettled(page, 3)
        let b = await boxes(page)
        t.log(`1400 boxes: ${JSON.stringify(b)}`)
        t.expect(b.length === 3 && b.every((box) => box.top === b[0].top), 'three across at 1400')

        t.step('typing in each window at 1400')
        for (let i = 0; i < 3; i++) {
            const words = sentence(`w${i}-1400`)
            await typeInWindow(page, i, words)
            await roomSettled(page, 3)
            await onceInEach(t, page, 3, words, `1400 typed in ${i}`)
        }
        await caretsRight(t, page, 3, '1400')
        await t.shot(page, 'peer3-1400')

        t.step('1000 wide: wrapped, typing in each again')
        await page.setViewportSize({ width: 1000, height: 1300 })
        await frames(page)
        b = await boxes(page)
        t.log(`1000 boxes: ${JSON.stringify(b)}`)
        t.expect(b.length === 3 && b[0].top === b[1].top && b[2].top > b[0].bottom, 'two across and one under at 1000')
        t.expect(b.every((box) => box.left >= 0 && box.left + box.width <= 1000), 'no window past the page’s edge at 1000')
        await caretsRight(t, page, 3, '1000 after the wrap')
        for (let i = 2; i >= 0; i--) {
            const words = sentence(`w${i}-1000`)
            await typeInWindow(page, i, words)
            await roomSettled(page, 3)
            await onceInEach(t, page, 3, words, `1000 typed in ${i}`)
        }
        await caretsRight(t, page, 3, '1000')
        await t.shot(page, 'peer3-1000')
    },
}

// Neighbour 1: the most the demo allows, six.
const acceptPeer6 = {
    name: 'accept-pl-peer6-the-most',
    tags: ['peer-and-loading', 'peer', 'acceptance'],
    async run(t) {
        const { page } = await freshPage(t, 1400, 1300)
        await page.goto(t.address('?peer=6'), { waitUntil: 'domcontentloaded' })
        await ready(page, { withText: true })
        t.eq(await windows(page).count(), 6, 'six windows')
        await roomSettled(page, 6, 60_000)
        const b = await boxes(page)
        t.log(`boxes: ${JSON.stringify(b)}`)
        t.expect(b.every((box) => box.width >= 400 && box.left + box.width <= 1400), 'each a usable width, none past the edge')
        const words = sentence('sixth')
        await typeInWindow(page, 5, words)
        await roomSettled(page, 6, 60_000)
        await onceInEach(t, page, 6, words, 'typed in the sixth')
        await caretsRight(t, page, 6, 'six', { placed: false })
        await t.shot(page, 'peer6-1400')
    },
}

// Neighbour 2: close one of the three (its window's ×).
const acceptPeerClose = {
    name: 'accept-pl-peer3-close-one',
    tags: ['peer-and-loading', 'peer', 'acceptance'],
    async run(t) {
        const { page } = await freshPage(t, 1400, 900)
        await page.goto(t.address('?peer=3'), { waitUntil: 'domcontentloaded' })
        await ready(page, { withText: true })
        await roomSettled(page, 3)
        const closers = windows(page).nth(2).locator('.dev-peer-close')
        t.log(`closers in the third window: ${JSON.stringify(await closers.allTextContents())}`)
        if (!t.expect((await closers.count()) === 1, 'the third window has its close button')) return
        await clickOn(page, closers.first())
        await t.within(page, async () => ((await windows(page).count()) === 2 ? true : null), 10_000, 'the third window gone')
        await frames(page)
        const b = await boxes(page)
        t.log(`after close: ${JSON.stringify(b)}`)
        t.expect(b.length === 2 && b[0].top === b[1].top, 'the two left side by side')
        await t.within(page, async () => {
            const people = (await stateAt(page, 0)).live?.people ?? []
            return people.filter((p) => !p.away).length === 1 ? people : null
        }, 15_000, 'the host hears one peer here once the third closed')
        const words = sentence('after-close')
        await typeInWindow(page, 1, words)
        await t.within(page, async () => (await page.evaluate(() => window.editors[0].getText())).includes(words.trim()), 10_000, 'the remaining peer’s words reach the host')
        await t.shot(page, 'peer3-closed-one')
    },
}

// Neighbour 3: reload the page of three.
const acceptPeerReload = {
    name: 'accept-pl-peer3-reload',
    tags: ['peer-and-loading', 'peer', 'acceptance'],
    async run(t) {
        const { page } = await freshPage(t, 1400, 900)
        await page.goto(t.address('?peer=3'), { waitUntil: 'domcontentloaded' })
        await ready(page, { withText: true })
        await roomSettled(page, 3)
        const words = sentence('before-reload')
        await typeInWindow(page, 1, words)
        await roomSettled(page, 3)
        t.step('reload')
        await page.reload({ waitUntil: 'domcontentloaded' })
        await ready(page, { withText: true })
        t.eq(await windows(page).count(), 3, 'three windows after the reload')
        await roomSettled(page, 3)
        const texts = await page.evaluate(() => window.editors.map((e) => e.getText()))
        t.expect(texts.every((x) => x === texts[0]), 'the three show the same note after the reload')
        t.log(`the words kept after reload: ${texts[0].includes(words.trim())}`)
        const again = sentence('after-reload')
        await typeInWindow(page, 2, again)
        await roomSettled(page, 3)
        await onceInEach(t, page, 3, again, 'after the reload')
        await t.shot(page, 'peer3-reloaded')
    },
}

// ------------------------------------------------------------------------------
// Item 2: the loading state on a first open, in the demo and in codeblock
// ------------------------------------------------------------------------------

// Codeblock's own demo (its dev server: `CODEBLOCK_URL`, 5224 by default)
// and the editor demo's snapshot, from the server the run is against.
const CODEBLOCK = process.env.CODEBLOCK_URL ?? 'http://127.0.0.1:5224/'
const snapshotOf = (t, name = 'snapshot.bin') => new URL(name, t.url).href

/** The counts a person saw, parsed: each "n/total". */
const counts = (seen) => seen.map((text) => text.match(/(\d+)\s*\/\s*(\d+)/)).filter(Boolean).map((m) => [Number(m[1]), Number(m[2])])

function progressReal(t, seen, where) {
    const c = counts(seen)
    t.log(`${where} seen (${seen.length}): ${JSON.stringify(seen.slice(0, 3))} … ${JSON.stringify(seen.slice(-2))}`)
    t.expect(seen.length > 0, `${where}: a loading line was shown`)
    t.expect(new Set(c.map(([done]) => done)).size >= 2, `${where}: the count moved (actual progress, not one fixed line)`)
    t.expect(c.every(([done, total], i) => done <= total && (i === 0 || done >= c[i - 1][0])), `${where}: the count only went up, never past the total`)
}

const acceptFirstOpen = {
    name: 'accept-pl-first-open-shows-progress',
    tags: ['peer-and-loading', 'restore', 'acceptance'],
    async run(t) {
        const { page } = await freshPage(t, 1400, 900, { record: true })
        await page.goto(t.address(''), { waitUntil: 'domcontentloaded' })
        const mid = await t.within(page, async () => {
            const r = (await stateOf(page))?.restore
            return r && (!r.active || (r.done > 0 && r.drawn)) ? r : null
        }, 60_000, 'the restore counting')
        if (mid?.active) await t.shot(page, 'first-open-preparing')
        await ready(page, { withText: true })
        await t.shot(page, 'first-open-opened')
        progressReal(t, await progressSeen(page), 'demo first open')
        t.expect(await page.evaluate(() => !document.querySelector('.cm-search-progress')), 'the line gone once open')
    },
}

/** The codeblock demo on its own, a fresh context, `?snapshot=`. */
async function codeblockOpen(t, query, { context = null } = {}) {
    if (!context) {
        context = await t.newContext()
        await context.addInitScript(recordProgress)
    }
    const page = await context.newPage()
    page.on('pageerror', (e) => t.log(`page error: ${e.message}`))
    page.on('console', (m) => m.type() === 'error' && t.log(`console.error: ${m.text().slice(0, 300)}`))
    await page.setViewportSize({ width: 1000, height: 700 })
    await page.goto(`${CODEBLOCK}${query}`, { waitUntil: 'domcontentloaded' })
    return { context, page }
}

const codeShown = (page) => page.evaluate(() => document.querySelector('#editor .cm-content')?.textContent ?? '')

const acceptCodeblock = {
    name: 'accept-pl-codeblock-snapshot-shows-progress',
    tags: ['peer-and-loading', 'restore', 'acceptance'],
    async run(t) {
        const { context, page } = await codeblockOpen(t, `?snapshot=${encodeURIComponent(snapshotOf(t))}`)
        t.step('codeblock alone, first open with a snapshot')
        const shown = await t.within(page, async () => (await page.evaluate(() => {
            const line = document.querySelector('.cm-search-progress')
            return line && line.getBoundingClientRect().height > 0 ? line.textContent : null
        })), 60_000, 'the progress line in codeblock’s toolbar')
        t.log(`first line: ${shown}`)
        if (shown) await t.shot(page, 'codeblock-preparing')
        await t.within(page, async () => (await page.evaluate(() => !document.querySelector('.cm-search-progress'))) && (await codeShown(page)).includes('hello'), 90_000, 'the line gone and example.ts shown')
        await t.shot(page, 'codeblock-opened')
        progressReal(t, await progressSeen(page), 'codeblock first open')

        t.step('the same link again: nothing more to restore')
        await page.reload({ waitUntil: 'domcontentloaded' })
        await t.within(page, async () => (await codeShown(page)).includes('hello'), 30_000, 'example.ts shown again')
        const again = await progressSeen(page)
        t.log(`second open seen: ${JSON.stringify(again)}`)
        t.eq(again, [], 'the second open says nothing')
        void context
    },
}

// Neighbour 1 (item 2): reload in the middle of the first restore.
const acceptReloadMid = {
    name: 'accept-pl-reload-mid-restore',
    tags: ['peer-and-loading', 'restore', 'acceptance'],
    async run(t) {
        const { page } = await freshPage(t, 1400, 900, { record: true })
        await page.goto(t.address(''), { waitUntil: 'domcontentloaded' })
        const mid = await t.within(page, async () => {
            const r = (await stateOf(page))?.restore
            return r && r.active && r.done > 0 ? r : null
        }, 60_000, 'the restore part way')
        t.log(`reloading at ${JSON.stringify(mid)}`)
        if (!mid) return
        await page.reload({ waitUntil: 'domcontentloaded' })
        await ready(page, { withText: true })
        const after = await stateOf(page)
        t.log(`second open: restore ${JSON.stringify(after.restore)}, seen ${JSON.stringify((await progressSeen(page)).slice(-2))}`)
        t.eq(after.file.path, 'test.md', 'the note opens after the interrupted restore')
        t.expect(!!after.restore && after.restore.done === after.restore.total && after.restore.total >= mid.total, 'the interrupted restore is finished on the next open (not a part vault said nothing about)')
        await t.shot(page, 'reload-mid-restore')
    },
}

// Neighbour 2 (item 2): codeblock with a snapshot link that is wrong.
const acceptCodeblockBad = {
    name: 'accept-pl-codeblock-bad-snapshot',
    tags: ['peer-and-loading', 'restore', 'acceptance'],
    // Acceptance pass 2026-11-04: a snapshot URL that is not a snapshot
    // (a missing file, which the dev server answers with its page) ended
    // in "CBOR: bad length" thrown on the page, nothing said. Fixed (fix
    // round 2): the toolbar's line says the snapshot could not be read, in
    // the danger colour, and the vault opens without it.
    async run(t) {
        const { page } = await codeblockOpen(t, `?snapshot=${encodeURIComponent(snapshotOf(t, 'no-such-snapshot.bin'))}`)
        const errors = []
        page.on('pageerror', (e) => errors.push(e.message))
        await t.within(page, async () => (await codeShown(page)).includes('hello') || null, 30_000, 'example.ts shown despite the bad snapshot')
        const said = await t.within(page, async () => page.evaluate(() => {
            const line = document.querySelector('.cm-search-progress.is-error')
            return line && line.getBoundingClientRect().height > 0 ? { text: line.textContent, color: getComputedStyle(line).color, plain: getComputedStyle(line.closest('.cm-toolbar-panel') ?? document.body).color } : null
        }), 30_000, 'the toolbar to say the snapshot could not be read')
        t.log(`said: ${JSON.stringify(said)}; seen ${JSON.stringify(await progressSeen(page))}`)
        t.expect(!!said && /^The snapshot could not be read: Not a snapshot/.test(said.text), 'the line says the snapshot could not be read')
        t.expect(!!said && said.color !== said.plain, 'in a colour of its own (the danger idiom)')
        t.expect(await page.evaluate(() => ![...document.querySelectorAll('.cm-search-progress')].some((l) => /^Preparing/.test(l.textContent))), 'no "Preparing…" line left standing')
        t.eq(errors, [], 'nothing thrown on the page')
        await t.shot(page, 'codeblock-bad-snapshot')
    },
}

// Neighbour 3 (item 2): a fresh browser's first open is `?peer=3`.
const acceptPeerFirstOpen = {
    name: 'accept-pl-peer3-first-open',
    tags: ['peer-and-loading', 'restore', 'peer', 'acceptance'],
    async run(t) {
        const { page } = await freshPage(t, 1400, 900, { record: true })
        await page.goto(t.address('?peer=3'), { waitUntil: 'domcontentloaded' })
        await t.within(page, async () => {
            const line = await page.evaluate(() => document.querySelector('.cm-search-progress')?.textContent ?? null)
            return line || ((await editorsOf(page)) === 3 ? 'opened' : null)
        }, 60_000, 'a progress line or the room')
        if (await page.evaluate(() => !!document.querySelector('.cm-search-progress'))) await t.shot(page, 'peer3-first-open-preparing')
        await ready(page, { withText: true })
        await roomSettled(page, 3, 60_000)
        progressReal(t, await progressSeen(page), '?peer=3 first open')
        t.expect(await page.evaluate(() => !document.querySelector('.cm-search-progress')), 'no line left once the room is open')
        await t.shot(page, 'peer3-first-open-opened')
    },
}

// Fix round 2: the editor demo's path, its snapshot not one (the route
// answers the page's own HTML, as a missing file is answered).
const demoBadSnapshot = {
    name: 'pl-fix-demo-bad-snapshot-said',
    tags: ['peer-and-loading', 'restore'],
    async run(t) {
        const context = await t.newContext()
        await context.addInitScript(() => localStorage.removeItem('ezco-demo-seeds'))
        await context.route('**/snapshot.bin', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>not a snapshot</title>' }))
        const page = await context.newPage()
        const errors = []
        page.on('pageerror', (e) => errors.push(e.message))
        await page.goto(t.address(''), { waitUntil: 'domcontentloaded' })
        await ready(page, { withText: true })
        const s = await stateOf(page)
        t.log(`restore ${JSON.stringify(s.restore)}`)
        t.expect(/^The snapshot could not be read: Not a snapshot/.test(s.restore?.error ?? ''), 'the editor was told the snapshot could not be read')
        t.expect(!s.busy.includes('restore'), 'the restore ended')
        t.eq(s.file.path, 'test.md', 'the note opens (the seeds) without the snapshot')
        const line = await page.evaluate(() => document.querySelector('.mac-titlebar .cm-search-progress.is-error')?.textContent ?? null)
        t.expect(!!line && line.startsWith('The snapshot could not be read'), `the title bar says so (${line})`)
        t.eq(errors, [], 'nothing thrown on the page')
        await t.shot(page, 'demo-bad-snapshot')
    },
}

scenarios.push(demoBadSnapshot, acceptPeer3, acceptPeer6, acceptPeerClose, acceptPeerReload, acceptFirstOpen, acceptCodeblock, acceptReloadMid, acceptCodeblockBad, acceptPeerFirstOpen)
