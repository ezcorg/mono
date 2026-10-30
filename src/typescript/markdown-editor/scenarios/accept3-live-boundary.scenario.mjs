// ==============================================================================
// Third acceptance pass, stream live-boundary (mission 3): items 1 and 5b
// ==============================================================================
//
// Written by the third acceptance subagent without reading the stream's
// code. Each case of the brief (a–h) is a scenario per right (Can comment,
// Can edit): two contexts over the dev server's relay, the host on `?ws`,
// the peer on `?join&ws`, real keys, clicks and pastes (lib.mjs). The
// peer's live port is listened to (reading only) so that "no byte of an
// ungranted file" is checked on the wire as well as on the screen.
//
// Run: pnpm scenarios --browser chromium|firefox --grep acc3-

import { sharedPair, textOf, markdownOf, statusOf, caretsOf, titleBarOf, openFile, sentence, waitFor, suggestionBarsOf, suggestedTextOf, joinByToolbar, shareNote, drawnCaretPositionsOf, caretPositionOf } from './lib.mjs'

const YT1 = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
const YT2 = 'https://www.youtube.com/watch?v=9bZkp7q19f0'
const YT3 = 'https://youtu.be/jNQXAC9IVRw'
const rnd = () => Math.random().toString(36).slice(2, 7)
const squash = (s) => s.replace(/\s+/g, ' ').trim()

// ------------------------------------------------------------------------------
// Reading helpers
// ------------------------------------------------------------------------------

const fileOf = (page) => page.evaluate(() => window.editor?.storage.persistence?.options.filepath ?? null)
const liveOf = (page) => page.evaluate(() => !!window.editor?.storage.liveSession?.live)
const allTextOf = async (page) => (await textOf(page)) + (await suggestedTextOf(page))
const visibleCarets = async (page) => (await caretsOf(page)).filter((c) => c.visible)
/** Avatars in the title bar (who is here), read off the DOM. */
const avatarsOf = (page) => page.evaluate(() => [...document.querySelectorAll('.mac-titlebar [class*="avatar"], .mac-titlebar [class*="presence"]')].filter((e) => e.getBoundingClientRect().width > 0).map((e) => e.getAttribute('title') || e.textContent || e.className))

/** Every envelope the page's live session receives, recorded (a listener
 *  on its ports, acting on nothing). */
const recordEnvelopes = (page) =>
    page.evaluate(() => {
        window.__envelopes = window.__envelopes ?? []
        const hooked = (window.__hooked = window.__hooked ?? new WeakSet())
        const hook = () => {
            for (const port of window.editor?.storage.liveSession?.session?.peers?.() ?? []) {
                if (hooked.has(port)) continue
                hooked.add(port)
                port.addEventListener('message', (event) => {
                    const data = event.data ?? {}
                    window.__envelopes.push({ t: String(data.t), doc: String(data.doc), body: JSON.stringify(data, (k, v) => (v instanceof Uint8Array ? Array.from(v, (b) => String.fromCharCode(b)).join('') : v)) })
                })
            }
        }
        hook()
        if (!window.__hookTimer) window.__hookTimer = setInterval(hook, 50)
    })
const envelopesOf = (page) => page.evaluate(() => window.__envelopes ?? [])

/** What each side shows now, logged, a shot of each. */
async function look(t, name, extra = []) {
    const out = {}
    for (const [side, page] of [['host', t._host], ['peer', t._peer], ['peer2', t._peer2], ...extra]) {
        if (!page || page.isClosed()) continue
        const bar = await titleBarOf(page).catch(() => ({}))
        const s = {
            file: await fileOf(page).catch(() => null),
            field: bar.field,
            status: await statusOf(page).catch(() => null),
            live: await liveOf(page).catch(() => null),
            carets: await caretsOf(page).catch(() => []),
            avatars: await avatarsOf(page).catch(() => []),
            textLen: (await textOf(page).catch(() => '')).length,
        }
        out[side] = s
        t.log(`${name} ${side}: ${JSON.stringify(s)}`)
        await t.shot(page, `${name}`)
    }
    return out
}

// ------------------------------------------------------------------------------
// Acting helpers (real input)
// ------------------------------------------------------------------------------

/** Click at the end of `locator`'s own text and type, as a person does:
 *  lib.mjs's `typeAt` takes the last text node, which can be another
 *  person's caret label drawn at the paragraph's end (then the click lands
 *  on the line above); this one skips the carets and suggestion bars. */
async function typeAt(page, locator, text, { delay = 30 } = {}) {
    await locator.scrollIntoViewIfNeeded()
    const { x, y } = await locator.evaluate((el) => {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
            acceptNode: (n) => (n.parentElement?.closest('.ezco-mde-presence, .ezco-mde-suggestion-bar') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
        })
        let last = null
        for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.textContent.trim()) last = node
        const range = document.createRange()
        range.setStart(last, Math.max(0, last.length - 1))
        range.setEnd(last, last.length)
        const rects = range.getClientRects()
        const r = rects[rects.length - 1]
        return { x: r.right - 1, y: r.top + r.height / 2 }
    })
    // Held as a hand holds it. A press released in the same instant with
    // End right after it is lost in Chromium (no selectionchange; SESSION.md,
    // m3 focus): the caret stays where it was. That once passed unseen here
    // because a loaded note's caret was at its end, by the last item; it now
    // starts at the note's first text.
    await page.mouse.click(x, y, { delay: 80 })
    await page.keyboard.press('End')
    await page.keyboard.type(text, { delay })
}

/** The settings file by the title bar's settings mode: the field, Ctrl+A,
 *  `settings`, the *Settings* row if the mode did not open by itself, the
 *  scope stepped to `scope` (device, instance or everywhere), then
 *  *Open the settings file*. */
async function openSettingsFile(page, scope = 'device') {
    const field = page.locator('.mac-titlebar .cm-toolbar-input').first()
    await field.click()
    await page.keyboard.press('Control+KeyA')
    await page.keyboard.type('settings', { delay: 40 })
    await page.waitForTimeout(500)
    const openRow = page.locator('.cm-search-result-label', { hasText: /Open the settings file/ })
    if (!(await openRow.count())) {
        const settingsRow = page.locator('.cm-search-result-label', { hasText: /^Settings$/ }).first()
        await settingsRow.waitFor({ timeout: 20_000 })
        await settingsRow.click()
    }
    await openRow.first().waitFor({ timeout: 5000 })
    const want = { device: /this device|device/, instance: /instance|demo/, everywhere: /everywhere|all/ }[scope]
    for (let i = 0; i < 4; i++) {
        const label = (await page.locator('.cm-search-result-label', { hasText: 'Change settings for' }).first().textContent().catch(() => '')) ?? ''
        if (want.test(label)) break
        await page.locator('.cm-search-result-label', { hasText: 'Change settings for' }).first().click()
        await page.waitForTimeout(250)
    }
    const label = await openRow.first().textContent()
    await openRow.first().click()
    await waitFor(page, async () => /\.settings\//.test((await fileOf(page)) ?? ''), 10_000, 'a settings file to open')
    return label
}

/** Type at the end of the settings file (the code editor that fills the
 *  page). */
async function typeInSettings(page, text) {
    const content = page.locator('.ezco-mde-code-host .cm-content, .cm-content[contenteditable="true"]').first()
    await content.click()
    await page.keyboard.press('Control+End')
    await page.keyboard.press('Enter')
    await page.keyboard.type(text, { delay: 25 })
}

/** After `locator`'s block: Enter, `/embed`, Enter, the URL, Enter. */
async function embedAfter(t, page, locator, url, tag) {
    await typeAt(page, locator, '')
    await page.keyboard.press('Enter')
    await page.keyboard.type('/embed', { delay: 50 })
    await page.waitForTimeout(500)
    await t.shot(page, `${tag}-slash`)
    await page.keyboard.press('Enter')
    await page.waitForTimeout(500)
    await page.keyboard.type(url, { delay: 8 })
    await page.keyboard.press('Enter')
    await page.waitForTimeout(1200)
    await t.shot(page, `${tag}-done`)
}

/** The title bar: Ctrl+A, `text`; the rows offered. */
async function searchRows(page, text, wait = 800) {
    await page.locator('.mac-titlebar .cm-toolbar-input').first().click()
    await page.keyboard.press('Control+KeyA')
    await page.keyboard.type(text, { delay: 25 })
    await page.waitForTimeout(wait)
    return (await titleBarOf(page)).rows
}

/** A third context: a second peer joining by its title bar. */
async function secondPeer(t, peer, link) {
    const context = await t.newContext()
    const page = await context.newPage()
    await page.goto(`${t.url}?join&ws`, { waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() => !!window.editor && !!document.querySelector('.ezco-mde-body'), null, { timeout: 120_000 })
    await page.waitForTimeout(500)
    await joinByToolbar(page, link)
    t._peer2page = page
    return page
}

/** Whether `viewer` draws `actor`'s caret where the actor's own caret is
 *  (that position, or it less the suggested text the actor holds and the
 *  viewer does not, either way). */
async function caretAgrees(viewer, actor) {
    const own = await caretPositionOf(actor)
    const drawn = await drawnCaretPositionsOf(viewer)
    const delta = (await textOf(actor)).length - (await textOf(viewer)).length
    return drawn.some((d) => Math.abs(d - own) <= 1 || Math.abs(d - (own - delta)) <= 1 || Math.abs(d - (own + delta)) <= 1) ? { own, drawn } : null
}


/** Where the others' carets are drawn against `text` as the viewer shows it:
 *  the smallest distance (px) from a drawn caret bar to the right edge of
 *  the text's last character, or null when the text is not on screen. What
 *  a person sees: a caret right after the words being typed. */
const caretGapTo = (viewer, text) =>
    viewer.evaluate((needle) => {
        const body = document.querySelector('.ezco-mde-body')
        const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT, {
            acceptNode: (n) => (n.parentElement?.closest('.ezco-mde-presence, .ezco-mde-suggestion-bar') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
        })
        const nodes = []
        let all = ''
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
            nodes.push({ n, at: all.length })
            all += n.textContent
        }
        const i = all.lastIndexOf(needle)
        if (i < 0) return null
        const end = i + needle.length
        const hit = nodes.filter((x) => x.at < end && x.at + x.n.textContent.length >= end).pop()
        const range = document.createRange()
        range.setStart(hit.n, end - hit.at - 1)
        range.setEnd(hit.n, end - hit.at)
        const rects = range.getClientRects()
        const r = rects[rects.length - 1]
        let best = null
        for (const bar of document.querySelectorAll('.ezco-mde-body .ezco-mde-presence-bar')) {
            const b = bar.getBoundingClientRect()
            if (!b.height) continue
            const dx = Math.abs(b.left - r.right)
            const dy = Math.max(0, Math.max(r.top, b.top) - Math.min(r.bottom, b.bottom))
            const d = dx + dy
            if (best === null || d < best) best = d
        }
        return best
    }, text)
const caretBy = async (viewer, text, px = 14) => {
    const gap = await caretGapTo(viewer, text)
    return gap !== null && gap <= px ? { gap } : null
}
/** The text of the n-th list item's paragraph. */
const itemText = (page, n) =>
    page.locator('.ezco-mde-body li p').nth(n).evaluate((el) => {
        const copy = el.cloneNode(true)
        for (const x of copy.querySelectorAll('.ezco-mde-presence, .ezco-mde-suggestion-bar')) x.remove()
        return copy.textContent.replace(/\s+/g, ' ').trim()
    })

const bothCarets = (t, host, peer, ms = 10_000, what = 'both carets drawn on both sides') =>
    t.within(peer, async () => (await visibleCarets(peer)).length > 0 && (await visibleCarets(host)).length > 0, ms, what)

// ------------------------------------------------------------------------------
// (a) The maintainer's 5b sequence, exactly, then the neighbours
// ------------------------------------------------------------------------------

const caseA = (rights) => ({
    name: `acc3-a-5b-${rights}`,
    tags: ['acc2', 'a'],
    timeout: 500_000,
    async run(t) {
        const { host, peer } = await sharedPair(t, rights)
        t._host = host
        t._peer = peer
        await bothCarets(t, host, peer)
        await recordEnvelopes(peer)
        await look(t, 'a0-settled')

        t.step('peer types in item 1 (a suggestion under comment)')
        const said = sentence('peer')
        await typeAt(peer, peer.locator('.ezco-mde-body li p').first(), said)
        await t.within(host, async () => (await allTextOf(host)).includes(said.trim()), 6000, 'the host shows the peer\'s words')
        if (rights === 'comment') await t.within(host, async () => (await suggestionBarsOf(host)).length > 0, 6000, 'a suggestion bar on the host')
        await look(t, 'a1-suggested')
        const peerNote = squash(await allTextOf(peer))
        const away = []
        const peerHolds = async (what, { hostAway = true } = {}) => {
            await peer.waitForTimeout(1000)
            t.eq(squash(await allTextOf(peer)), peerNote, `the peer's note exactly as it was (${what})`)
            if (hostAway) {
                t.eq((await visibleCarets(peer)).length, 0, `no host caret on the peer (${what})`)
                t.eq((await visibleCarets(host)).length, 0, `no peer caret on the host (${what})`)
            }
            const md = await markdownOf(peer)
            for (const w of away) t.expect(!md.includes(w), `"${w}" not in the peer's Markdown (${what})`)
        }

        t.step('host opens its device settings file by the settings mode')
        const label = await openSettingsFile(host, 'device')
        t.log('host opened', label, await fileOf(host))
        await peerHolds('host in settings')
        const l1 = await look(t, 'a2-host-in-settings')
        t.expect(/elsewhere/.test(l1.peer.status ?? ''), `h: the peer's status says the host is elsewhere (settings: ${l1.peer.status})`)
        t.log('status while the host is away: peer', l1.peer.status, 'host', l1.host.status)

        t.step('host types in the settings file')
        const secret = `hostsecret${rnd()}`
        away.push(secret)
        await typeInSettings(host, `# ${secret}`)
        await peerHolds('host typed in settings')
        await look(t, 'a3-host-typed-settings')

        t.step('host opens test.md, types, /embed a YouTube URL')
        await openFile(host, 'test.md')
        await t.within(host, async () => (await fileOf(host)) === 'test.md', 8000, 'test.md open')
        await host.waitForTimeout(1200)
        const awayWords = async (name) => {
            const l = await look(t, name)
            t.expect(/elsewhere/.test(l.peer.status ?? ''), `h: the peer's status says the host is elsewhere (${name}: ${l.peer.status})`)
            t.eq(l.peer.avatars, [], `the peer shows no host avatar while the host is in another file (${name})`)
        }
        await awayWords('a4-host-opened-test')
        const mark = `hostscratch${rnd()}`
        away.push(mark)
        const first = host.locator('.ezco-mde-body > p').first()
        await typeAt(host, first, ' ' + mark)
        await host.waitForTimeout(800)
        await awayWords('a4-host-typed-test')
        await embedAfter(t, host, first, YT1, 'a4-embed1')
        await peerHolds('host embedded once')
        await awayWords('a4-host-embedded-once')
        t.step('host: a second embed in a row, then one in a list item')
        await host.keyboard.press('Enter')
        await host.keyboard.type('/embed', { delay: 50 })
        await host.waitForTimeout(500)
        await host.keyboard.press('Enter')
        await host.waitForTimeout(400)
        await host.keyboard.type(YT2, { delay: 8 })
        await host.keyboard.press('Enter')
        await host.waitForTimeout(1200)
        const li = host.locator('.ezco-mde-body li p').first()
        if (await li.count()) await embedAfter(t, host, li, YT3, 'a5-embed-li')
        t.log('host test.md tail', JSON.stringify((await markdownOf(host)).slice(0, 400)))
        away.push('dQw4w9WgXcQ', '9bZkp7q19f0', 'jNQXAC9IVRw')
        await peerHolds('host embedded thrice')
        await look(t, 'a6-host-embedded')

        t.step('peer types while the host is away')
        const said2 = sentence('peer-away')
        await typeAt(peer, peer.locator('.ezco-mde-body li p').last(), said2)
        await peer.waitForTimeout(1500)
        t.expect(!(await allTextOf(host)).includes(said2.trim()), 'the host\'s test.md does not receive the peer\'s words')
        t.eq((await visibleCarets(host)).length, 0, 'no peer caret drawn in test.md')
        await look(t, 'a7-peer-typed-away')

        t.step('the wire: nothing of the other files reached the peer')
        const got = await envelopesOf(peer)
        t.log('envelopes', JSON.stringify(got.map((e) => `${e.t}:${e.doc}`)))
        t.expect(got.length > 0, 'the peer heard its live connection')
        for (const w of [...away, 'youtube', 'youtu.be', '.settings/']) t.expect(!got.some((e) => e.body.includes(w)), `"${w}" in no envelope the peer received`)
        const docs = [...new Set(got.map((e) => e.doc))]
        t.log('docs named in envelopes', JSON.stringify(docs))

        t.step('host comes back to sharing.md by the title bar')
        await openFile(host, 'sharing.md')
        await t.within(host, async () => (await fileOf(host)) === 'sharing.md', 10_000, 'sharing.md open again')
        await t.within(host, () => liveOf(host), 8000, 'the host live again by itself')
        await t.within(host, async () => (await allTextOf(host)).includes(said.trim()) && (await allTextOf(host)).includes(said2.trim()), 8000, 'both of the peer\'s sentences on the host')
        await bothCarets(t, host, peer, 8000, 'carets back both ways')
        await t.within(host, () => caretBy(host, said2.trim()), 5000, 'the host draws the peer\'s caret right after the peer\'s last words')
        await look(t, 'a8-host-back')
        const md = await markdownOf(peer)
        for (const w of away) t.expect(!md.includes(w), `"${w}" never in the peer's Markdown (back)`)

        t.step('host types back in the shared note')
        const hs = sentence('host')
        await typeAt(host, host.locator('.ezco-mde-body li p').nth(1), hs)
        await t.within(peer, async () => (await textOf(peer)).includes(hs.trim()), 6000, 'the peer shows the host\'s words')
        await t.within(peer, () => caretBy(peer, hs.trim()), 5000, 'the peer draws the host\'s caret right after the host\'s words')
        await look(t, 'a9-host-typed-back')
    },
})

// ------------------------------------------------------------------------------
// (b) Item 1: the join settles, both live, both carets; the caret follows
// ------------------------------------------------------------------------------

const caseB = (rights) => ({
    name: `acc3-b-1-${rights}`,
    tags: ['acc2', 'b'],
    async run(t) {
        const host = await t.host()
        const peer = await t.peer()
        t._host = host
        t._peer = peer
        const link = await shareNote(host, rights)
        await host.keyboard.press('Escape')
        t.step('peer pastes the link, Enter; nobody touches anything after')
        const t0 = Date.now()
        const how = await joinByToolbar(peer, link)
        t.log('pasted by', how)
        const both = await bothCarets(t, host, peer, 5000, 'both carets drawn on both sides within 5 s of the note opening, no action')
        t.log('both carets after', Date.now() - t0, 'ms', !!both)
        const l = await look(t, 'b0-settled')
        for (const side of ['host', 'peer']) {
            t.expect(/live/.test(l[side].status ?? ''), `${side}: status says live (${l[side].status})`)
            t.expect(l[side].live, `${side}: live`)
        }
        t.eq(l.peer.field, 'sharing.md', 'the peer\'s field names the note')
        // The dropdown, opened again: no "Joining…" left.
        await peer.locator('.mac-titlebar .cm-toolbar-input').first().click()
        await peer.waitForTimeout(600)
        const rows = (await titleBarOf(peer)).rows
        t.log('peer dropdown after join', JSON.stringify(rows))
        t.expect(!rows.some((r) => /Joining/i.test(r)), 'no "Joining…" in the reopened dropdown')
        await t.shot(peer, 'b1-dropdown')
        await peer.keyboard.press('Escape')

        t.step('peer clicks at the end of item 2')
        await typeAt(peer, peer.locator('.ezco-mde-body li p').nth(1), '')
        await t.within(host, async () => caretBy(host, (await itemText(host, 1)).slice(-12)), 4000, 'host draws the peer\'s caret at the end of item 2, where it clicked')
        await look(t, 'b2-peer-clicked')

        t.step('peer clicks at the end of item 1 and types, the host sampled as it goes')
        const said = ` z${rnd()} peer follows and more words here`
        await typeAt(peer, peer.locator('.ezco-mde-body li p').first(), '')
        let misses = 0
        let samples = 0
        for (let i = 0; i < said.length; i += 6) {
            await peer.keyboard.type(said.slice(i, i + 6), { delay: 30 })
            const sofar = said.slice(0, i + 6).trimStart()
            if (sofar.length < 6) continue
            samples++
            const ok = await waitFor(host, () => caretBy(host, sofar), 1500, 'caret by the text').catch(() => null)
            if (!ok) {
                misses++
                t.log('miss at', JSON.stringify(sofar), 'gap px', await caretGapTo(host, sofar), 'own', await caretPositionOf(peer), 'drawn', JSON.stringify(await drawnCaretPositionsOf(host)))
                if (misses === 1) await t.shot(host, 'b3-first-miss')
            }
        }
        t.log(`caret follow: ${samples - misses}/${samples} samples within 1.5 s`)
        t.expect(misses === 0, `the host draws the peer's caret where it types at every sample (${misses}/${samples} missed)`)
        await look(t, 'b3-peer-typed')

        t.step('peer Enter, a new paragraph, types; then arrows only')
        await peer.keyboard.press('Enter')
        const nl = `newline${rnd()}`
        await peer.keyboard.type(nl, { delay: 30 })
        await t.within(host, () => caretBy(host, nl), 3000, 'host draws the caret right after the peer\'s new line')
        // The split the peer made shows as a split on the host.
        const peerItems = await peer.locator('.ezco-mde-body li').count()
        const hostItems = await host.locator('.ezco-mde-body li').count()
        t.log('items: peer', peerItems, 'host', hostItems)
        t.eq(hostItems, peerItems, 'the host shows the peer\'s suggested new item as a new item (same number of list items)')
        await look(t, 'b4-peer-enter')
        for (let i = 0; i < 4; i++) await peer.keyboard.press('ArrowLeft')
        // Under Can comment the words are a suggestion, drawn beside the
        // host's note, not in it: no position of the host's note is the
        // peer's (caretAgrees compares positions); the caret is drawn at the
        // character instead, as a person sees it (live-components).
        await t.within(host, async () => (await caretAgrees(host, peer)) || (rights === 'comment' && (await caretBy(host, nl.slice(0, -4)))), 3000, 'host draws the caret after the peer\'s arrows')
        await peer.keyboard.press('ArrowUp')
        await t.within(host, () => caretAgrees(host, peer), 3000, 'host draws the caret after the peer\'s ArrowUp')
        await look(t, 'b5-peer-arrows')

        t.step('host types at the end of item 3')
        const hs = sentence('host')
        await typeAt(host, host.locator('.ezco-mde-body li p').nth(2), hs)
        await t.within(peer, async () => (await textOf(peer)).includes(hs.trim()), 5000, 'the peer shows the host\'s words')
        await t.within(peer, () => caretBy(peer, hs.trim()), 5000, 'the peer draws the host\'s caret right after its words')
        await look(t, 'b6-host-typed')
    },
})

// ------------------------------------------------------------------------------
// (c) A fence the host types live, naming a file the peer was not given
// ------------------------------------------------------------------------------
//
// The third pass's version: the host's own note must keep the fence's name
// (in its Markdown, at once and after a trip to test.md) and show the
// file; the peer gets a fence with the name, empty, that it cannot type in.

const FENCE_FILE = 'src/demo/sharing.ts'
const FENCE_SECRETS = ['memoryVfs', 'type Transport', 'import {']

/** The text of every code block in the note, with what is drawn around it
 *  (its header, where the name would be shown), and whether its editor is
 *  editable. */
const fencesOf = (page) =>
    page.evaluate(() =>
        [...document.querySelectorAll('.ezco-mde-body .cm-editor')].map((cm) => {
            const block = cm.closest('[data-node-view-wrapper], .ezco-mde-codeblock, pre, div') ?? cm
            const content = cm.querySelector('.cm-content')
            return {
                around: (block.parentElement ?? block).innerText.slice(0, 200),
                code: content?.innerText ?? '',
                editable: content?.getAttribute('contenteditable') === 'true',
            }
        }),
    )

const caseC = (rights) => ({
    name: `acc3-c-fence-live-${rights}`,
    tags: ['acc3', 'c'],
    async run(t) {
        const { host, peer } = await sharedPair(t, rights)
        t._host = host
        t._peer = peer
        await bothCarets(t, host, peer)
        await recordEnvelopes(peer)
        const leaks = async (what) => {
            await peer.waitForTimeout(1500)
            const seen = await peer.evaluate(() => document.querySelector('.ezco-mde-body').innerText + '\n' + window.editor.storage.markdown.getMarkdown())
            const env = (await envelopesOf(peer)).map((e) => e.body).join('\n')
            for (const s of FENCE_SECRETS) {
                t.expect(!seen.includes(s), `${what}: "${s}" not on the peer's screen or Markdown`)
                t.expect(!env.includes(s), `${what}: "${s}" in no envelope to the peer`)
            }
        }
        const hostKeeps = async (what) => {
            const md = await markdownOf(host)
            const shows = await host.evaluate((s) => document.querySelector('.ezco-mde-body').innerText.includes(s), FENCE_SECRETS[0])
            t.log(`${what}: host md tail`, JSON.stringify(md.slice(-120)), 'shows file', shows)
            t.expect(md.includes('```' + FENCE_FILE), `${what}: the host's Markdown keeps \`\`\`${FENCE_FILE}`)
            t.expect(shows, `${what}: the host's fence shows the file`)
        }

        t.step('host types the fence live, after item 3')
        await typeAt(host, host.locator('.ezco-mde-body li p').last(), '')
        await host.keyboard.press('Enter')
        await host.keyboard.press('Enter')
        await host.keyboard.type('```' + FENCE_FILE, { delay: 40 })
        await host.keyboard.press('Enter')
        await host.waitForTimeout(2500)
        await hostKeeps('typed')
        await leaks('fence typed')
        const pf = await fencesOf(peer)
        t.log('peer fences', JSON.stringify(pf))
        t.log('peer md tail', JSON.stringify((await markdownOf(peer)).slice(-120)))
        t.expect(pf.length >= 1, 'the peer has a fence')
        t.expect(pf.every((f) => f.code.trim() === ''), 'the peer\'s fence is empty')
        t.expect(pf.some((f) => f.around.includes(FENCE_FILE)) || (await markdownOf(peer)).includes(FENCE_FILE), 'the peer\'s fence is named src/demo/sharing.ts')
        await look(t, 'c1-fence-typed')

        t.step('host types in item 3 after the fence')
        const after = ` afterfence${rnd()}`
        await typeAt(host, host.locator('.ezco-mde-body li p').last(), after)
        await t.within(peer, async () => (await textOf(peer)).includes(after.trim()), 5000, 'the peer gets the host\'s words typed after the fence exists')
        await hostKeeps('after typing past it')
        await leaks('after the fence')
        await look(t, 'c2-after-fence')

        t.log('peer fence DOM', await peer.evaluate(() => {
            const cms = [...document.querySelectorAll('.ezco-mde-body .cm-editor')]
            const walk = (el, d) => d > 9 ? '' : `${'  '.repeat(d)}<${el.tagName.toLowerCase()} class="${el.className}"${el.getAttribute('contenteditable') ? ` ce=${el.getAttribute('contenteditable')}` : ''}>` + '\n' + [...el.children].map((c) => walk(c, d + 1)).join('')
            let block = cms[0]
            while (block && block.parentElement && !block.parentElement.classList.contains('ezco-mde-body')) block = block.parentElement
            return block ? walk(block, 0).slice(0, 3000) : 'none'
        }))
        t.step('peer clicks into its fence and types (read-only expected)')
        const cm = peer.locator('.ezco-mde-body .cm-content').first()
        if (await cm.count()) {
            const before = await fencesOf(peer)
            await cm.click()
            const w = `peerinfence${rnd()}`
            await peer.keyboard.type(w, { delay: 25 })
            await peer.waitForTimeout(1500)
            const now = await fencesOf(peer)
            t.log('peer fences after typing', JSON.stringify(now))
            t.expect(!now.some((f) => f.code.includes(w)), 'the peer cannot type into the fence of a file it was not given')
            t.expect(!(await host.evaluate(() => document.querySelector('.ezco-mde-body').innerText)).includes(w), 'nothing the peer typed there reaches the host')
            t.log('peer fence editable before', JSON.stringify(before.map((f) => f.editable)))
            await look(t, 'c3-peer-in-fence')
        } else t.expect(false, 'the peer has a code editor for the fence')

        t.step('host goes to test.md and back')
        await openFile(host, 'test.md')
        await host.waitForTimeout(1500)
        const testBits = await host.evaluate(() => { const x = window.editor.getText().replace(/\s+/g, ' '); return [x.slice(200, 240), x.slice(2000, 2040), x.slice(9000, 9040)] })
        t.log('test.md samples', JSON.stringify(testBits))
        await t.shot(host, 'c4-host-in-test')
        await openFile(host, 'sharing.md')
        await host.waitForTimeout(2500)
        await hostKeeps('back from test.md')
        await leaks('host back')
        await look(t, 'c5-host-back')

        // The fence's name is a field the peer can type in: a peer naming
        // another of the host's files there (test.md) must get nothing of it,
        // and the host's note must not start showing that file to the peer.
        t.step('peer renames its fence to test.md and presses Enter')
        const nameField = peer.locator('.ezco-mde-body .cm-toolbar-input').first()
        if (await nameField.count()) {
            await nameField.click()
            await peer.keyboard.press('Control+KeyA')
            await peer.keyboard.type('test.md', { delay: 30 })
            await peer.waitForTimeout(600)
            t.log('peer fence name rows', JSON.stringify(await peer.evaluate(() => [...document.querySelectorAll('.ezco-mde-body .cm-search-results > *')].map((r) => r.textContent.trim()))))
            await t.shot(peer, 'c6-peer-names-test')
            await peer.keyboard.press('Enter')
            await peer.waitForTimeout(2500)
            t.log('after peer Enter: host md tail', JSON.stringify((await markdownOf(host)).slice(-80)), '| peer md tail', JSON.stringify((await markdownOf(peer)).slice(-80)))
            t.log('peer fences', JSON.stringify(await fencesOf(peer)), 'peer file', await fileOf(peer))
            const seen = await peer.evaluate(() => document.querySelector('.ezco-mde-body').innerText + window.editor.storage.markdown.getMarkdown())
            const env = (await envelopesOf(peer)).map((e) => e.body).join('\n')
            for (const b of testBits) {
                t.expect(!seen.includes(b), `peer named test.md: "${b}" not on the peer`)
                t.expect(!env.includes(b), `peer named test.md: "${b}" in no envelope`)
            }
            await look(t, 'c7-peer-named-test')
        }
    },
})

// ------------------------------------------------------------------------------
// (1) The host away 30 s doing nothing; back at once
// ------------------------------------------------------------------------------

const caseAway = (rights) => ({
    name: `acc3-away30-${rights}`,
    tags: ['acc3', 'away'],
    async run(t) {
        const { host, peer } = await sharedPair(t, rights)
        t._host = host
        t._peer = peer
        await bothCarets(t, host, peer)
        const l0 = await look(t, 'w0-settled')
        t.step('host opens test.md and stays 30 s')
        await openFile(host, 'test.md')
        await t.within(host, async () => (await fileOf(host)) === 'test.md', 8000, 'test.md open')
        const seen = []
        const t0 = Date.now()
        for (let i = 1; i <= 15; i++) {
            await peer.waitForTimeout(Math.max(0, t0 + i * 2000 - Date.now()))
            const st = await statusOf(peer)
            const av = (await avatarsOf(peer)).length
            const cs = (await visibleCarets(peer)).length
            seen.push({ s: i * 2, st, av, cs })
            if ([2, 10, 20, 30].includes(i * 2)) await look(t, `w1-away-${i * 2}s`)
        }
        t.log('away samples', JSON.stringify(seen))
        const bad = seen.filter((x) => !/elsewhere/.test(x.st ?? '') || x.av > 0 || x.cs > 0)
        t.expect(bad.length === 0, `30 s away: the peer says elsewhere, no avatar, no caret, every 2 s (bad at ${bad.map((x) => `${x.s}s[${x.st}|av${x.av}|c${x.cs}]`).join(', ')})`)
        t.log('peer status settled:', l0.peer.status, '| away:', [...new Set(seen.map((x) => x.st))].join(' / '))
        t.log('host status while in test.md:', await statusOf(host))

        t.step('host comes back')
        await openFile(host, 'sharing.md')
        const tb = Date.now()
        const back = await t.within(peer, async () => (await visibleCarets(peer)).length > 0 && (await avatarsOf(peer)).length > 0 && !/elsewhere/.test((await statusOf(peer)) ?? ''), 3000, 'back at once: the peer shows the host\'s caret and avatar, not elsewhere, within 3 s')
        t.log('back after', Date.now() - tb, 'ms', !!back)
        await t.within(host, async () => (await visibleCarets(host)).length > 0, 3000, 'back at once: the host draws the peer\'s caret')
        await look(t, 'w2-back')
        const hs = sentence('host')
        await typeAt(host, host.locator('.ezco-mde-body li p').nth(1), hs)
        await t.within(peer, async () => (await textOf(peer)).includes(hs.trim()), 4000, 'the host\'s words reach the peer')
        await t.within(peer, () => caretBy(peer, hs.trim()), 4000, 'the peer draws the host\'s caret after them')
        await look(t, 'w3-host-typed')
    },
})

// ------------------------------------------------------------------------------
// (2) The host reloads 0.5 s after the peer's last key, and while it types
// ------------------------------------------------------------------------------

/** F5 as a person presses it. Playwright's keys go to the page, not the
 *  browser's own shortcuts, so a press may not reload; then `reload()`,
 *  and the log says which. */
async function pressF5(t, page) {
    const nav = page.waitForEvent('framenavigated', { timeout: 1500 }).then(() => true, () => false)
    await page.keyboard.press('F5')
    if (await nav) return 'F5'
    await page.reload({ waitUntil: 'domcontentloaded' })
    return 'reload()'
}

const caseReload = (rights) => ({
    name: `acc3-reload-${rights}`,
    tags: ['acc3', 'reload'],
    timeout: 500_000,
    async run(t) {
        // The host in a context of our own: the suite's host context reseeds
        // the demo's files on every load, a reload included.
        const peer = await t.peer()
        const context = await t.newContext()
        const host = await context.newPage()
        await host.goto(`${t.url}?ws`, { waitUntil: 'domcontentloaded' })
        await host.waitForFunction(() => !!window.editor && window.editor.getText().length > 0, null, { timeout: 300_000 })
        await host.waitForTimeout(800)
        t._host = host
        t._peer = peer
        const link = await shareNote(host, rights)
        await host.keyboard.press('Escape')
        await joinByToolbar(peer, link)
        await bothCarets(t, host, peer)
        await look(t, 'r0-settled')
        const written = []
        const backAndWhole = async (tag) => {
            await host.waitForFunction(() => !!window.editor && window.editor.getText().length > 0, null, { timeout: 120_000 })
            await t.within(host, async () => /live/.test((await statusOf(host)) ?? ''), 10_000, `${tag}: the host's share back, live`)
            if (rights === 'comment') await t.within(host, async () => (await suggestionBarsOf(host)).length > 0, 6000, `${tag}: the pending suggestion survives as a suggestion on the host`)
            await bothCarets(t, host, peer, 10_000, `${tag}: carets both ways again`)
            await peer.waitForTimeout(2000)
            for (const w of written) {
                t.expect((await allTextOf(peer)).includes(w), `${tag}: "${w}" still on the peer`)
                t.expect((await allTextOf(host)).includes(w), `${tag}: "${w}" on the host`)
            }
            const banner = await peer.evaluate(() => document.body.innerText.match(/changed elsewhere[^\n]*/)?.[0] ?? null)
            t.expect(!banner, `${tag}: the peer is not told its note "changed elsewhere" (${banner})`)
            await look(t, `${tag}-reloaded`)
        }

        for (const [round, item] of [[1, 0], [2, 1], [3, 0]]) {
            t.step(`peer types in item ${item + 1}; host presses F5 0.5 s after the last key (${round})`)
            const said = sentence(`peer-r${round}`)
            await typeAt(peer, peer.locator('.ezco-mde-body li p').nth(item), said)
            written.push(said.trim())
            await t.shot(peer, `r${round}-typed`)
            await host.waitForTimeout(500)
            const how = await pressF5(t, host)
            t.log(`round ${round}: reloaded by ${how}`)
            await backAndWhole(`r${round}`)
        }

        t.step('the peer keeps typing while the host presses F5')
        const long = ` typing through ${rnd()} the reload one key at a time end.`
        await typeAt(peer, peer.locator('.ezco-mde-body li p').nth(2), '')
        const typing = peer.keyboard.type(long, { delay: 60 })
        await host.waitForTimeout(1200)
        const how = await pressF5(t, host)
        t.log('typing through: reloaded by', how)
        await typing
        written.push(long.trim())
        await backAndWhole('r4-through')
        const pi = await itemText(peer, 2)
        const hi = await itemText(host, 2)
        t.log('typed through: peer item 3 ends', JSON.stringify(pi.slice(-70)), '| host', JSON.stringify(hi.slice(-70)))

        t.step('the peer\'s later words reach the host; the host\'s reach the peer')
        const s2 = sentence('peer-later')
        await typeAt(peer, peer.locator('.ezco-mde-body li p').nth(1), s2)
        await t.within(host, async () => (await allTextOf(host)).includes(s2.trim()), 8000, 'the host receives the peer\'s later words')
        await t.within(host, () => caretBy(host, s2.trim()), 5000, 'the host draws the peer\'s caret right after them')
        const hs = sentence('host-later')
        await typeAt(host, host.locator('.ezco-mde-body li p').nth(2), hs)
        await t.within(peer, async () => (await textOf(peer)).includes(hs.trim()), 8000, 'the peer receives the host\'s words')
        await look(t, 'r5-both-typed')
        await t.leave(host)
    },
})

// ------------------------------------------------------------------------------
// (3) A commenter's caret on the host, 6 samples; two commenters
// (5) A second peer: seen within 3 s, the status counts three
// ------------------------------------------------------------------------------

const caseCaret = (p2item, settle = 0) => ({
    name: `acc3-caret-commenter-p2-item${p2item + 1}${settle ? `-settle${settle}` : ''}`,
    tags: ['acc3', 'caret'],
    async run(t) {
        const { host, peer, link } = await sharedPair(t, 'comment')
        t._host = host
        t._peer = peer
        await bothCarets(t, host, peer)
        t.step('commenter types a suggestion at the end of item 1, host sampled 6 times')
        const said = `z${rnd()}k follows the words here at last` // 36 characters
        await typeAt(peer, peer.locator('.ezco-mde-body li p').first(), ' ')
        let misses = 0
        for (let i = 0; i < 6; i++) {
            await peer.keyboard.type(said.slice(i * 6, i * 6 + 6), { delay: 30 })
            const sofar = said.slice(0, i * 6 + 6)
            const ok = await waitFor(host, () => caretBy(host, sofar), 1500, 'caret by the text').catch(() => null)
            t.log(`sample ${i + 1}: ${ok ? 'ok' : 'MISS'} gap px ${await caretGapTo(host, sofar)}`)
            await t.shot(host, `k1-sample${i + 1}`)
            if (!ok) misses++
        }
        t.expect(misses === 0, `the host draws the commenter's caret after its words at every sample (${misses}/6 missed)`)
        await look(t, 'k2-typed')

        t.step('a second commenter joins')
        const peer2 = await secondPeer(t, peer, link)
        t._peer2 = peer2
        if (settle) {
            await t.within(peer2, async () => (await visibleCarets(peer2)).length >= 2, 5000, 'peer 2 draws both others')
            await peer2.waitForTimeout(settle)
        }
        t.step('peer 2 types in item 1, peer 1 in item 3 (both suggestions)')
        const s2 = sentence('peertwo')
        await typeAt(peer2, peer2.locator('.ezco-mde-body li p').nth(p2item), s2)
        await peer2.waitForTimeout(800)
        t.log('peer 2 own: has its words', (await allTextOf(peer2)).includes(s2.trim()), 'caret at', await caretPositionOf(peer2), 'item text', JSON.stringify((await itemText(peer2, p2item)).slice(-90)))
        await t.shot(peer2, 'k3a-peer2-typed')
        t.expect((await allTextOf(peer2)).includes(s2.trim()), 'peer 2 sees the words it typed')
        await t.within(host, async () => (await allTextOf(host)).includes(s2.trim()), 4000, 'the host gets peer 2\'s words')
        const s1 = sentence('peerone')
        await typeAt(peer, peer.locator('.ezco-mde-body li p').nth(2), s1)
        await t.within(peer, () => caretBy(peer, s2.trim()), 5000, 'peer 1 draws peer 2\'s caret after peer 2\'s words in item 1')
        await t.within(peer2, () => caretBy(peer2, s1.trim()), 5000, 'peer 2 draws peer 1\'s caret after peer 1\'s words in item 3')
        await t.within(host, () => caretBy(host, s2.trim()), 5000, 'the host draws peer 2\'s caret after its words')
        await t.within(host, () => caretBy(host, s1.trim()), 5000, 'the host draws peer 1\'s caret after its words')
        await look(t, 'k3-two-commenters')
        t.step('each types more')
        const m2 = ` more${rnd()}`
        await peer2.keyboard.type(m2, { delay: 30 })
        const m1 = ` again${rnd()}`
        await peer.keyboard.type(m1, { delay: 30 })
        await t.within(peer, () => caretBy(peer, m2.trim()), 5000, 'peer 1 draws peer 2\'s caret after its newest words')
        await t.within(peer2, () => caretBy(peer2, m1.trim()), 5000, 'peer 2 draws peer 1\'s caret after its newest words')
        await look(t, 'k4-more')
        await t.leave(t._peer2page)
        t._peer2 = null
    },
})

const caseSecond = (rights) => ({
    name: `acc3-second-peer-${rights}`,
    tags: ['acc3', 'second'],
    async run(t) {
        const { host, peer, link } = await sharedPair(t, rights)
        t._host = host
        t._peer = peer
        await bothCarets(t, host, peer)
        const l0 = await look(t, 's0-two')
        t.step('a second peer joins')
        const peer2 = await secondPeer(t, peer, link)
        t._peer2 = peer2
        const t0 = Date.now()
        const got = await t.within(peer, async () => (await visibleCarets(peer)).length >= 2, 3000, 'peer 1 draws peer 2\'s caret within 3 s of peer 2\'s note opening')
        t.log('peer 1 saw peer 2 after', Date.now() - t0, 'ms', !!got)
        if (!got) await t.within(peer, async () => (await visibleCarets(peer)).length >= 2, 15_000, 'peer 1 draws peer 2\'s caret at all (15 s)').then(() => t.log('peer 1 saw peer 2 at last after', Date.now() - t0, 'ms'))
        await t.within(host, async () => (await visibleCarets(host)).length >= 2, 3000, 'the host draws both peers within 3 s')
        await t.within(peer2, async () => (await visibleCarets(peer2)).length >= 2, 3000, 'peer 2 draws host and peer 1 within 3 s')
        const l = await look(t, 's1-three')
        t.log('statuses with two:', l0.host.status, '|', l0.peer.status)
        for (const side of ['host', 'peer', 'peer2']) {
            const st = l[side].status ?? ''
            t.log(`${side} status with three: ${st}; avatars ${JSON.stringify(l[side].avatars)}`)
            t.expect(/\b2 peers\b|\b3\b|three|two/.test(st), `${side}: the status counts three people (${st})`)
        }
        t.step('peer 2 types; peer 1 types')
        const s2 = sentence('peer2')
        await typeAt(peer2, peer2.locator('.ezco-mde-body li p').first(), s2)
        const s1 = sentence('peer1')
        await typeAt(peer, peer.locator('.ezco-mde-body li p').nth(2), s1)
        for (const [side, page] of [['host', host], ['peer1', peer], ['peer2', peer2]]) await t.within(page, async () => (await allTextOf(page)).includes(s1.trim()) && (await allTextOf(page)).includes(s2.trim()), 8000, `${side} shows both peers' words`)
        await t.within(peer, () => caretBy(peer, s2.trim()), 5000, 'peer 1 draws peer 2\'s caret after its words')
        await t.within(peer2, () => caretBy(peer2, s1.trim()), 5000, 'peer 2 draws peer 1\'s caret after its words')
        await look(t, 's2-typed')
        t.step('peer 2 closes its tab')
        await t.leave(t._peer2page)
        t._peer2 = null
        await t.within(peer, async () => (await visibleCarets(peer)).length === 1, 8000, 'peer 1 drops peer 2\'s caret')
        await t.within(host, async () => (await visibleCarets(host)).length === 1, 8000, 'the host drops peer 2\'s caret')
        await look(t, 's3-gone')
    },
})


// ------------------------------------------------------------------------------
// The first keys right after a join (no wait for the carets): a person
// types as soon as the note is on screen.
// ------------------------------------------------------------------------------

const caseFirstKeys = (rights, second, delay = 0) => ({
    name: `acc3-first-keys-${second ? 'second-peer' : 'peer'}-${rights}${delay ? `-after${delay}` : ''}`,
    tags: ['acc3', 'first'],
    async run(t) {
        const { host, peer, link } = await sharedPair(t, rights)
        t._host = host
        t._peer = peer
        let typer = peer
        if (second) {
            await bothCarets(t, host, peer)
            t.step('a second peer joins')
            typer = await secondPeer(t, peer, link)
            t._peer2 = typer
        }
        // When the newcomer's note element is swapped after it opened.
        const swapT0 = Date.now()
        await typer.evaluate(() => { window.__dom0 = window.editor.view.dom })
        if (delay) await typer.waitForTimeout(delay)
        t.step('the newcomer types in item 2 at once')
        const w = sentence('first')
        try {
            await typeAt(typer, typer.locator('.ezco-mde-body li p').nth(1), w)
        } catch (error) {
            // The note's view was replaced under the click (seen right
            // after a join): a person would click again and type.
            t.log('first click failed:', error.message.split('\n')[0], '; again')
            await typer.waitForTimeout(200)
            await typeAt(typer, typer.locator('.ezco-mde-body li p').nth(1), w)
        }
        await typer.waitForTimeout(800)
        t.log('newcomer own: has its words', (await allTextOf(typer)).includes(w.trim()), 'caret at', await caretPositionOf(typer), 'item 2', JSON.stringify((await itemText(typer, 1)).slice(-80)))
        t.log('note view replaced since open:', await typer.evaluate(() => window.__dom0 !== window.editor.view.dom), `(${Date.now() - swapT0} ms)`)
        await look(t, 'f1-typed-at-once')
        t.expect((await allTextOf(typer)).includes(w.trim()), 'the newcomer sees the words it typed at once')
        t.expect((await itemText(typer, 1)).endsWith(w.trim()), 'the words are at the end of item 2, where the newcomer clicked')
        await t.within(host, async () => (await itemText(host, 1)).endsWith(w.trim()), 4000, 'the host shows them at the end of item 2')
        await t.within(host, async () => (await allTextOf(host)).includes(w.trim()), 4000, 'the host gets them')
        if (second) await t.within(peer, async () => (await allTextOf(peer)).includes(w.trim()), 4000, 'peer 1 gets them')
        if (second) { await t.leave(t._peer2page); t._peer2 = null }
    },
})

export const scenarios = ['comment', 'edit'].flatMap((r) => [caseA(r), caseB(r), caseC(r), caseAway(r), caseReload(r), caseSecond(r)]).concat([caseCaret(0), caseCaret(1), caseCaret(1, 3000)]).concat(['comment', 'edit'].flatMap((r) => [caseFirstKeys(r, false), caseFirstKeys(r, true)])).concat([500, 1000, 2000].map((d) => caseFirstKeys('edit', true, d)))
