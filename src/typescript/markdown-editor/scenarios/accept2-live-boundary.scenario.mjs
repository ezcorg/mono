// ==============================================================================
// Second acceptance pass, stream live-boundary (mission 3): items 1 and 5b
// ==============================================================================
//
// Written by the second acceptance subagent without reading the stream's
// code. Each case of the brief (a–h) is a scenario per right (Can comment,
// Can edit): two contexts over the dev server's relay, the host on `?ws`,
// the peer on `?join&ws`, real keys, clicks and pastes (lib.mjs). The
// peer's live port is listened to (reading only) so that "no byte of an
// ungranted file" is checked on the wire as well as on the screen.
//
// Run: pnpm scenarios --browser chromium|firefox --grep acc2-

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
        // No text of its own (a paragraph holding only an embed's card): its
        // box's end.
        if (!last) {
            const box = el.getBoundingClientRect()
            return { x: box.right - 4, y: box.top + Math.min(box.height / 2, 12) }
        }
        const range = document.createRange()
        range.setStart(last, Math.max(0, last.length - 1))
        range.setEnd(last, last.length)
        const rects = range.getClientRects()
        const r = rects[rects.length - 1]
        return { x: r.right - 1, y: r.top + r.height / 2 }
    })
    await page.mouse.click(x, y, { delay: 80 }) // (held: see lib.mjs's typeAt)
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
    name: `acc2-a-5b-${rights}`,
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
    name: `acc2-b-1-${rights}`,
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

const caseC = (rights) => ({
    name: `acc2-c-fence-live-${rights}`,
    tags: ['acc2', 'c'],
    async run(t) {
        const FILE = 'src/demo/sharing.ts'
        const SECRETS = ['memoryVfs', 'type Transport', 'import {']
        const { host, peer } = await sharedPair(t, rights)
        t._host = host
        t._peer = peer
        await bothCarets(t, host, peer)
        await recordEnvelopes(peer)
        const leaks = async (what) => {
            await peer.waitForTimeout(2000)
            const seen = await peer.evaluate(() => document.querySelector('.ezco-mde-body').innerText + '\n' + window.editor.storage.markdown.getMarkdown())
            const env = (await envelopesOf(peer)).map((e) => e.body).join('\n')
            for (const s of SECRETS) {
                t.expect(!seen.includes(s), `${what}: "${s}" not on the peer's screen or Markdown`)
                t.expect(!env.includes(s), `${what}: "${s}" in no envelope to the peer`)
            }
        }

        t.step('host types the fence live, after item 3')
        await typeAt(host, host.locator('.ezco-mde-body li p').last(), '')
        await host.keyboard.press('Enter')
        await host.keyboard.press('Enter')
        await host.keyboard.type('```' + FILE, { delay: 40 })
        await host.keyboard.press('Enter')
        await host.waitForTimeout(2500)
        const hostShows = await host.evaluate((s) => document.querySelector('.ezco-mde-body').innerText.includes(s), SECRETS[0])
        t.log('host shows the file in its fence', hostShows)
        t.log('host md tail', JSON.stringify((await markdownOf(host)).slice(-200)))
        t.log('peer md tail', JSON.stringify((await markdownOf(peer)).slice(-200)))
        await leaks('fence typed')
        await look(t, 'c1-fence-typed')

        t.step('host types inside its fence')
        const inFence = `hostinfence${rnd()}`
        await host.keyboard.type(`// ${inFence}`, { delay: 25 })
        await host.waitForTimeout(1500)
        const env = (await envelopesOf(peer)).map((e) => e.body).join('\n')
        const seen = squash(await markdownOf(peer))
        t.log('peer has host fence text', seen.includes(inFence), 'in envelopes', env.includes(inFence))
        await leaks('host typed in its fence')
        await look(t, 'c2-host-typed-in-fence')

        t.step('host clicks back into item 3 and types (live still flows past the fence)')
        const after = ` afterfence${rnd()}`
        await typeAt(host, host.locator('.ezco-mde-body li p').last(), after)
        await t.within(peer, async () => (await textOf(peer)).includes(after.trim()), 5000, 'the peer gets the host\'s words typed after the fence exists')
        await leaks('after the fence')
        await look(t, 'c3-after-fence')

        t.step('host pastes a second fence naming the same file, on a new paragraph')
        await typeAt(host, host.locator('.ezco-mde-body li p').last(), '')
        await host.keyboard.press('Enter')
        await host.keyboard.press('Enter')
        const pasted = '```' + FILE + '\n```\n'
        const ok = await host.evaluate((x) => navigator.clipboard.writeText(x).then(() => true, () => false), pasted).catch(() => false)
        t.log('clipboard written', ok)
        if (ok) await host.keyboard.press('Control+KeyV')
        else await host.keyboard.insertText(pasted)
        await host.waitForTimeout(2500)
        t.log('host fences', await host.locator('.ezco-mde-body .cm-content').count(), 'peer fences', await peer.locator('.ezco-mde-body .cm-content').count())
        await leaks('fence pasted')
        await look(t, 'c4-fence-pasted')

        t.step('the host\'s own note keeps the fence\'s name (away and back)')
        t.log('host md now', JSON.stringify((await markdownOf(host)).slice(-160)))
        await openFile(host, 'test.md')
        await host.waitForTimeout(1500)
        await openFile(host, 'sharing.md')
        await host.waitForTimeout(2500)
        const md = await markdownOf(host)
        t.log('host md back', JSON.stringify(md.slice(-160)))
        t.expect(md.includes('```' + FILE), 'the host\'s note still names src/demo/sharing.ts in its fence')
        await leaks('host back')
        await look(t, 'c4b-host-back')

        if (rights === 'edit') {
            t.step('peer clicks into its copy of the fence and types')
            const cm = peer.locator('.ezco-mde-body .cm-content').first()
            if (await cm.count()) {
                await cm.click()
                await peer.keyboard.type(`peerinfence${rnd()}`, { delay: 25 })
                await peer.waitForTimeout(1500)
                await look(t, 'c5-peer-in-fence')
                await leaks('peer typed in the fence')
            } else t.log('the peer has no code editor for the fence')
        }
    },
})

// ------------------------------------------------------------------------------
// (d) The peer's "Create new file" from the title bar
// ------------------------------------------------------------------------------

const caseD = (rights) => ({
    name: `acc2-d-create-${rights}`,
    tags: ['acc2', 'd'],
    async run(t) {
        const { host, peer } = await sharedPair(t, rights)
        t._host = host
        t._peer = peer
        await bothCarets(t, host, peer)
        const hostBase = squash(await allTextOf(host))
        const name = `peer-own-${rnd()}.md`

        t.step('peer types a new name in the title bar')
        const rows = await searchRows(peer, name, 1500)
        t.log('rows', JSON.stringify(rows))
        await t.shot(peer, 'd1-rows')
        const offers = rows.filter((r) => /Create new file|Save as|Rename to|Delete/.test(r))
        if (rights === 'comment') {
            t.eq(offers, [], 'Can comment: no Create / Save as / Rename / Delete offered')
            t.step('commenter presses Enter on the typed name anyway')
            await peer.keyboard.press('Enter')
            await peer.waitForTimeout(1500)
            const l = await look(t, 'd2-comment-enter')
            t.log('after Enter: file', l.peer.file, 'field', l.peer.field)
            t.step('commenter clicks into the note and types')
            const w = `commenterafter${rnd()}`
            await typeAt(peer, peer.locator('.ezco-mde-body li p').first(), ' ' + w)
            await peer.waitForTimeout(1500)
            const fieldNow = (await titleBarOf(peer)).field
            const reached = (await allTextOf(host)).includes(w)
            t.log('field', fieldNow, 'reached host', reached)
            t.expect(!reached || fieldNow === 'sharing.md', 'what the commenter types reaches the shared note only while its field names sharing.md')
            await look(t, 'd3-comment-typed')
            // The palette too: no file commands.
            await peer.locator('.mac-titlebar .cm-toolbar-input').first().click()
            await peer.keyboard.press('Control+KeyA')
            await peer.keyboard.press('Backspace')
            await peer.waitForTimeout(600)
            const empty = (await titleBarOf(peer)).rows
            t.log('commenter rows, empty field', JSON.stringify(empty))
            t.expect(!empty.some((r) => /Delete|Rename|Save as|Create new/.test(r)), 'Can comment: the empty field offers no file commands either')
            await t.shot(peer, 'd4-comment-empty-field')
            await peer.keyboard.press('Escape')
            return
        }
        t.expect(offers.some((r) => r.includes('Create new file')), 'Can edit: Create new file offered')
        await peer.locator('.cm-search-result-label', { hasText: `Create new file "${name}"` }).first().click()
        for (const ms of [500, 2500]) {
            await peer.waitForTimeout(ms)
            await look(t, `d2-created-${ms}`)
        }
        const file = await fileOf(peer)
        const field = (await titleBarOf(peer)).field
        const text = squash(await textOf(peer))
        const opened = field === name && text !== hostBase && !text.includes('Share it')
        const notice = await peer.evaluate(() => [...document.querySelectorAll('[role="status"], [role="alert"], .ezco-mde-toast, [class*="notice"], [class*="toast"]')].map((e) => e.textContent?.trim()).filter(Boolean))
        t.log('after create: file', file, 'field', field, 'text head', JSON.stringify(text.slice(0, 60)), 'notices', JSON.stringify(notice))
        t.expect(opened || (field === 'sharing.md' && notice.length > 0), 'the new file is open, or the peer is told it was not created and the field names sharing.md')

        t.step('peer clicks into the note and types')
        const w = `peerown${rnd()}`
        await peer.locator('.ezco-mde-body').first().click({ position: { x: 60, y: 30 } })
        await peer.keyboard.press('Control+End')
        await peer.keyboard.type(w, { delay: 25 })
        await peer.waitForTimeout(2000)
        const fieldNow = (await titleBarOf(peer)).field
        const reached = (await allTextOf(host)).includes(w)
        t.log('typed; field', fieldNow, 'file', await fileOf(peer), 'reached host', reached)
        t.expect(!(reached && fieldNow !== 'sharing.md'), 'nothing typed reaches the shared note while the field names another file')
        if (fieldNow !== 'sharing.md') t.eq((await visibleCarets(host)).length, 0, 'the host draws no caret of a peer in another file')
        await look(t, 'd3-typed')

        t.step('host types meanwhile; peer\'s other note gets nothing')
        const hs = sentence('host')
        await typeAt(host, host.locator('.ezco-mde-body li p').nth(1), hs)
        await host.waitForTimeout(1500)
        if ((await titleBarOf(peer)).field !== 'sharing.md') t.expect(!(await textOf(peer)).includes(hs.trim()), 'the peer\'s own note does not receive the host\'s words')
        await look(t, 'd4-host-typed')

        t.step('peer goes back to sharing.md by name')
        const back = await searchRows(peer, 'sharing', 1500)
        t.log('rows for sharing', JSON.stringify(back))
        await t.shot(peer, 'd5-search-sharing')
        const row = peer.locator('.cm-search-result-label', { hasText: /^sharing\.md$/ })
        if (await row.count()) {
            await row.first().click()
            await t.within(peer, async () => (await textOf(peer)).includes(hs.trim()), 8000, 'back: the host\'s words on the peer')
            await bothCarets(t, host, peer, 8000, 'back: carets both ways')
        } else {
            t.expect(false, 'the peer finds sharing.md by name')
            await peer.keyboard.press('Escape')
        }
        await look(t, 'd6-back')
    },
})

// ------------------------------------------------------------------------------
// (e) The host reloads
// ------------------------------------------------------------------------------

const caseE = (rights) => ({
    name: `acc2-e-reload-${rights}`,
    tags: ['acc2', 'e'],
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
        await look(t, 'e0-settled')

        t.step('peer types (pending suggestion under comment)')
        const said = sentence('peer')
        await typeAt(peer, peer.locator('.ezco-mde-body li p').first(), said)
        const typedAt = Date.now()
        await t.within(host, async () => (await allTextOf(host)).includes(said.trim()), 6000, 'host shows the peer\'s words')
        await look(t, 'e1-peer-typed')
        t.log('reloading', Date.now() - typedAt, 'ms after the peer\'s last key')
        const peerBefore = squash(await allTextOf(peer))

        const written = [said.trim()]
        for (let round = 1; round <= 2; round++) {
            // Round 1 reloads about a second after the last words, as a
            // person might; round 2 waits eight seconds first.
            if (round === 2) await host.waitForTimeout(8000)
            t.step(`host reloads (${round})`)
            await host.reload({ waitUntil: 'domcontentloaded' })
            // The peer during the gap.
            await peer.waitForTimeout(300)
            t.log('peer during reload: status', await statusOf(peer), 'carets', JSON.stringify(await caretsOf(peer)))
            await t.shot(peer, `e2-${round}-gap`)
            await host.waitForFunction(() => !!window.editor && window.editor.getText().length > 0, null, { timeout: 120_000 })
            await t.within(host, async () => /live/.test((await statusOf(host)) ?? ''), 10_000, `reload ${round}: the host's share back, live`)
            await t.within(host, async () => (await allTextOf(host)).includes(said.trim()), 10_000, `reload ${round}: the peer's earlier words still on the host`)
            if (rights === 'comment') await t.within(host, async () => (await suggestionBarsOf(host)).length > 0, 6000, `reload ${round}: the pending suggestion survives as a suggestion`)
            await bothCarets(t, host, peer, 10_000, `reload ${round}: carets both ways again`)
            await peer.waitForTimeout(1500)
            for (const w of written) {
                t.expect((await allTextOf(peer)).includes(w), `reload ${round}: "${w}" still on the peer`)
                t.expect((await allTextOf(host)).includes(w), `reload ${round}: "${w}" still on the host`)
            }
            const banner = await peer.evaluate(() => document.body.innerText.match(/changed elsewhere[^\n]*/)?.[0] ?? null)
            t.log('peer banner', banner)
            t.expect(!banner, `reload ${round}: the peer is not told its note "changed elsewhere" (${banner})`)
            const l = await look(t, `e3-${round}-reloaded`)
            t.log('statuses after reload', l.host.status, '|', l.peer.status)

            t.step(`peer types after reload ${round}`)
            const s2 = sentence(`peer-after${round}`)
            written.push(s2.trim())
            await typeAt(peer, peer.locator('.ezco-mde-body li p').nth(1), s2)
            await t.within(host, async () => (await allTextOf(host)).includes(s2.trim()), 8000, `reload ${round}: the host receives the peer's later words`)
            await t.within(host, () => caretBy(host, s2.trim()), 5000, `reload ${round}: the host draws the peer's caret right after its words`)
            const hs = sentence(`host-after${round}`)
            written.push(hs.trim())
            await typeAt(host, host.locator('.ezco-mde-body li p').nth(2), hs)
            await t.within(peer, async () => (await textOf(peer)).includes(hs.trim()), 8000, `reload ${round}: the peer receives the host's words`)
            await look(t, `e4-${round}-both-typed`)
        }

        t.step('host closes its tab')
        await host.close()
        await peer.waitForTimeout(6000)
        const st = await statusOf(peer)
        const cs = await visibleCarets(peer)
        t.log('peer after host closed: status', st, 'carets', JSON.stringify(cs))
        t.eq(cs.length, 0, 'host gone: no ghost caret on the peer')
        t.expect(!/synced with 1 peer/.test(st ?? ''), `host gone: the peer's status does not claim a peer (${st})`)
        await t.shot(peer, 'e5-host-closed')
        await t.leave(host)
    },
})

// ------------------------------------------------------------------------------
// (f) A second peer: the peers' carets on each other
// ------------------------------------------------------------------------------

const caseF = (rights) => ({
    name: `acc2-f-two-peers-${rights}`,
    tags: ['acc2', 'f'],
    async run(t) {
        const { host, peer, link } = await sharedPair(t, rights)
        t._host = host
        t._peer = peer
        await bothCarets(t, host, peer)
        t.step('a second peer joins')
        const peer2 = await secondPeer(t, peer, link)
        t._peer2 = peer2
        const t0 = Date.now()
        await t.within(host, async () => (await visibleCarets(host)).length >= 2, 8000, 'the host draws both peers\' carets')
        await t.within(peer, async () => (await visibleCarets(peer)).length >= 2, 8000, 'peer 1 draws two carets (host, peer 2)')
        await t.within(peer2, async () => (await visibleCarets(peer2)).length >= 2, 8000, 'peer 2 draws two carets (host, peer 1)')
        t.log('three carets settled after', Date.now() - t0, 'ms')
        await look(t, 'f1-three')

        t.step('peer 2 types in item 1; peer 1 types in item 3')
        const s2 = sentence('peer2')
        await typeAt(peer2, peer2.locator('.ezco-mde-body li p').first(), s2)
        const s1 = sentence('peer1')
        await typeAt(peer, peer.locator('.ezco-mde-body li p').nth(2), s1)
        for (const [side, page] of [['host', host], ['peer1', peer], ['peer2', peer2]]) {
            await t.within(page, async () => (await allTextOf(page)).includes(s1.trim()) && (await allTextOf(page)).includes(s2.trim()), 8000, `${side} shows both peers' words`)
        }
        await t.within(peer, () => caretBy(peer, s2.trim()), 5000, 'peer 1 draws peer 2\'s caret right after peer 2\'s words')
        await t.within(peer2, () => caretBy(peer2, s1.trim()), 5000, 'peer 2 draws peer 1\'s caret right after peer 1\'s words')
        for (const [side, page] of [['host', host], ['peer1', peer], ['peer2', peer2]]) {
            const i1 = await itemText(page, 0)
            const i3 = await itemText(page, 2)
            t.log(side, 'item 1:', JSON.stringify(i1.slice(-60)), 'item 3:', JSON.stringify(i3.slice(-80)))
            t.expect(i1.endsWith(s2.trim()), `${side}: peer 2's words at the end of item 1, where it typed them`)
            t.expect(i3.endsWith(s1.trim()), `${side}: peer 1's words at the end of item 3, where it typed them`)
        }
        t.log('carets', JSON.stringify({ host: await caretsOf(host), peer: await caretsOf(peer), peer2: await caretsOf(peer2) }))
        await look(t, 'f2-typed')

        t.step('peer 2 closes its tab')
        await t.leave(t._peer2page)
        t._peer2 = null
        await t.within(peer, async () => (await visibleCarets(peer)).length === 1, 8000, 'peer 1 drops peer 2\'s caret')
        await t.within(host, async () => (await visibleCarets(host)).length === 1, 8000, 'the host drops peer 2\'s caret')
        const l = await look(t, 'f3-peer2-gone')
        t.log('status after peer2 left: host', l.host.status, 'peer', l.peer.status)
    },
})

// ------------------------------------------------------------------------------
// (g) The peer leaves to its own settings file, and finds the note by name
// (h) The status words while the other side is away
// ------------------------------------------------------------------------------

const caseG = (rights) => ({
    name: `acc2-g-peer-away-${rights}`,
    tags: ['acc2', 'g', 'h'],
    async run(t) {
        const { host, peer } = await sharedPair(t, rights)
        t._host = host
        t._peer = peer
        await bothCarets(t, host, peer)
        const l0 = await look(t, 'g0-settled')
        const said = sentence('peer')
        await typeAt(peer, peer.locator('.ezco-mde-body li p').first(), said)
        await t.within(host, async () => (await allTextOf(host)).includes(said.trim()), 6000, 'host shows the peer\'s words')

        t.step('peer opens its own settings file and types')
        const label = await openSettingsFile(peer, 'device')
        t.log('peer opened', label, await fileOf(peer))
        const psecret = `peersecret${rnd()}`
        await typeInSettings(peer, `# ${psecret}`)
        await peer.waitForTimeout(2000)
        const l1 = await look(t, 'g1-peer-in-settings')
        t.eq((await visibleCarets(host)).length, 0, 'host draws no caret of the peer in its settings')
        t.expect(!(await markdownOf(host)).includes(psecret), 'nothing of the peer\'s settings reaches the host')
        t.log('h: host status while the peer is away:', l1.host.status, '| before:', l0.host.status)
        t.expect(l1.host.status !== l0.host.status, `h: the host's status words change while the peer is elsewhere (${l1.host.status})`)

        t.step('host types meanwhile')
        const hs = sentence('host')
        await typeAt(host, host.locator('.ezco-mde-body li p').nth(1), hs)
        await host.waitForTimeout(1500)
        await look(t, 'g2-host-typed')

        t.step('peer finds sharing.md by name in its title bar')
        const rows = await searchRows(peer, 'sharing', 1500)
        t.log('peer rows for sharing', JSON.stringify(rows))
        await t.shot(peer, 'g3-search')
        const row = peer.locator('.cm-search-result-label', { hasText: /^sharing\.md$/ })
        const found = (await row.count()) > 0
        t.expect(found, 'the peer finds sharing.md by name')
        if (found) await row.first().click()
        else {
            await peer.keyboard.press('Escape')
            return
        }
        await t.within(peer, async () => (await textOf(peer)).includes(hs.trim()), 8000, 'back: the host\'s words meanwhile on the peer')
        await t.within(peer, async () => (await allTextOf(peer)).includes(said.trim()), 4000, 'back: the peer\'s earlier words still on the peer')
        await t.within(host, async () => (await allTextOf(host)).includes(said.trim()), 4000, 'back: the peer\'s earlier words still on the host')
        await bothCarets(t, host, peer, 8000, 'back: carets both ways')
        await t.within(peer, () => liveOf(peer), 5000, 'back: the peer live by itself')
        await look(t, 'g4-back')

        t.step('h: the peer finds it again by the browse list (empty field, /)')
        const browse = await searchRows(peer, '/', 1500)
        t.log('peer browse rows', JSON.stringify(browse))
        await t.shot(peer, 'g5-browse')
        await peer.keyboard.press('Escape')

        t.step('h: host away in another note; the peer\'s status')
        await openFile(host, 'test.md')
        await host.waitForTimeout(2500)
        const l2 = await look(t, 'g6-host-away')
        t.log('h: peer status while host away:', l2.peer.status, '| settled:', l0.peer.status)
        t.expect(l2.peer.status !== l0.peer.status, `h: the peer's status words change while the host is elsewhere (${l2.peer.status})`)
        await openFile(host, 'sharing.md')
        await bothCarets(t, host, peer, 8000, 'host back: carets both ways')
        const l3 = await look(t, 'g7-host-back')
        t.log('h: statuses back', l3.host.status, '|', l3.peer.status)
    },
})


/** (e, timing) Can edit: how long after the peer's last words a host's
 *  reload keeps them: the peer types, the host reloads after `ms`. */
const caseE2 = {
    name: 'acc2-e2-reload-timing-edit',
    tags: ['acc2', 'e'],
    timeout: 500_000,
    async run(t) {
        const peer = await t.peer()
        const context = await t.newContext()
        const host = await context.newPage()
        await host.goto(`${t.url}?ws`, { waitUntil: 'domcontentloaded' })
        await host.waitForFunction(() => !!window.editor && window.editor.getText().length > 0, null, { timeout: 300_000 })
        await host.waitForTimeout(800)
        t._host = host
        t._peer = peer
        const link = await shareNote(host, 'edit')
        await host.keyboard.press('Escape')
        await joinByToolbar(peer, link)
        await bothCarets(t, host, peer)
        for (const [item, ms] of [[0, 1500], [1, 1500], [0, 4000], [1, 8000], [0, 8000]]) {
            t.step(`peer types in item ${item + 1}, host reloads ${ms} ms after`)
            const w = sentence(`peer-i${item + 1}-${ms}ms`)
            await typeAt(peer, peer.locator('.ezco-mde-body li p').nth(item), w)
            t.log(`typed: on the peer right after typing ${(await textOf(peer)).includes(w.trim())}`)
            await t.shot(peer, `e2-i${item + 1}-${ms}-typed`)
            await t.within(host, async () => (await textOf(host)).includes(w.trim()), 5000, 'host shows the words')
            await host.waitForTimeout(ms)
            await host.reload({ waitUntil: 'domcontentloaded' })
            await host.waitForFunction(() => !!window.editor && window.editor.getText().length > 0, null, { timeout: 120_000 })
            await t.within(host, async () => /live/.test((await statusOf(host)) ?? ''), 10_000, 'host live again')
            await peer.waitForTimeout(2500)
            const onPeer = (await textOf(peer)).includes(w.trim())
            const onHost = (await textOf(host)).includes(w.trim())
            t.log(`${ms} ms: on peer ${onPeer}, on host ${onHost}; peer item ${item + 1} ends ${JSON.stringify((await itemText(peer, item)).slice(-50))}`)
            t.expect(onPeer && onHost, `reload ${ms} ms after the peer's words: they survive on both sides`)
            await look(t, `e2-i${item + 1}-${ms}`)
        }
        t.step('the peer keeps typing while the host reloads')
        const long = ` typing through ${rnd()} the reload, one key at a time, end.`
        await typeAt(peer, peer.locator('.ezco-mde-body li p').nth(2), '')
        const typing = peer.keyboard.type(long, { delay: 60 })
        await host.waitForTimeout(1200)
        await host.reload({ waitUntil: 'domcontentloaded' })
        await typing
        await host.waitForFunction(() => !!window.editor && window.editor.getText().length > 0, null, { timeout: 120_000 })
        await peer.waitForTimeout(4000)
        const pi = await itemText(peer, 2)
        const hi = await itemText(host, 2)
        t.log('typed through: peer item 3 ends', JSON.stringify(pi.slice(-70)), 'host', JSON.stringify(hi.slice(-70)))
        t.expect(pi.endsWith(long.trim()), 'typing through the reload: the peer keeps every key it typed')
        t.expect(hi.endsWith(long.trim()), 'typing through the reload: the host gets every key the peer typed')
        await look(t, 'e2-typed-through')
        await t.leave(host)
    },
}


/** (h) The host away a while, doing nothing, then an embed: what the peer
 *  shows over time. */
const caseH = (rights) => ({
    name: `acc2-h-away-long-${rights}`,
    tags: ['acc2', 'h'],
    async run(t) {
        const { host, peer } = await sharedPair(t, rights)
        t._host = host
        t._peer = peer
        await bothCarets(t, host, peer)
        await openFile(host, 'test.md')
        const seen = []
        for (let i = 0; i < 10; i++) {
            await peer.waitForTimeout(2000)
            seen.push(`${(i + 1) * 2}s ${/elsewhere/.test((await statusOf(peer)) ?? '') ? 'elsewhere' : 'HERE'} avatars=${(await avatarsOf(peer)).length}`)
        }
        t.log('idle away:', seen.join(' | '))
        t.expect(seen.every((x) => x.includes('elsewhere') && x.endsWith('avatars=0')), 'h: 20 s idle in test.md, the peer says elsewhere throughout, no avatar')
        await look(t, 'h1-idle-20s')
        t.step('host does an /embed in test.md')
        const first = host.locator('.ezco-mde-body > p').first()
        await embedAfter(t, host, first, YT1, 'h2-embed')
        const after = []
        for (let i = 0; i < 4; i++) {
            await peer.waitForTimeout(1000)
            after.push(`${i + 1}s ${/elsewhere/.test((await statusOf(peer)) ?? '') ? 'elsewhere' : 'HERE'} avatars=${(await avatarsOf(peer)).length} carets=${(await visibleCarets(peer)).length}`)
        }
        t.log('after embed:', after.join(' | '))
        t.expect(after.every((x) => x.includes('elsewhere') && x.includes('avatars=0') && x.endsWith('carets=0')), 'h: after an /embed in test.md the peer still says elsewhere, no avatar, no caret')
        await look(t, 'h3-after-embed')
        t.step('host types a plain word after the embed')
        await typeAt(host, first, ' plain')
        await peer.waitForTimeout(2000)
        t.log('after typing:', await statusOf(peer), JSON.stringify(await avatarsOf(peer)))
        await look(t, 'h4-after-typing')

        t.step('host back; the peer away in its settings file 20 s')
        await openFile(host, 'sharing.md')
        await bothCarets(t, host, peer, 8000, 'carets back both ways')
        await openSettingsFile(peer, 'device')
        const hostSeen = []
        for (let i = 0; i < 10; i++) {
            await host.waitForTimeout(2000)
            hostSeen.push(`${(i + 1) * 2}s ${/elsewhere/.test((await statusOf(host)) ?? '') ? 'elsewhere' : 'HERE'} avatars=${(await avatarsOf(host)).length} carets=${(await visibleCarets(host)).length}`)
        }
        t.log('peer idle away, host shows:', hostSeen.join(' | '))
        t.expect(hostSeen.every((x) => x.includes('elsewhere') && x.includes('avatars=0') && x.endsWith('carets=0')), 'h: 20 s with the peer in its settings, the host says elsewhere throughout, no avatar, no caret')
        await look(t, 'h5-peer-idle-20s')
    },
})

export const scenarios = ['comment', 'edit'].flatMap((r) => [caseA(r), caseB(r), caseC(r), caseD(r), caseE(r), caseF(r), caseG(r), caseH(r)]).concat([caseE2])
