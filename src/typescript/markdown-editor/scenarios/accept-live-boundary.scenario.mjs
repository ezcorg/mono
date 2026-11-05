// SPDX-License-Identifier: AGPL-3.0-only
// ==============================================================================
// Acceptance, stream live-boundary (mission 3): items 1 and 5b, one matrix
// ==============================================================================
//
// Written by three acceptance subagents without reading the stream's code
// (`accept-`, `accept2-`, `accept3-live-boundary.scenario.mjs`, in git
// history; the acceptance records keep their scenario names, and so does
// this file wherever a scenario is kept). Two contexts over the dev
// server's relay, the host on `?ws`, the peer on `?join&ws`, real keys,
// clicks and pastes (lib.mjs). The peer's live port is listened to (reading
// only) so that "no byte of an ungranted file" is checked on the wire as
// well as on the screen.
//
// Folded into one (operator message m8), deduplicated. Kept, by pass:
//
// - pass 2 `acc2-a-5b` (the maintainer's 5b sequence: settings file, test.md,
//   three embeds, the wire, back). Pass 3's `acc3-a-5b` was the same code;
//   pass 1's `accept-5b` a subset (one embed, scratch.md): both dropped.
// - pass 2 `acc2-b-1` (the join settles; the caret followed at every
//   sample, Enter, arrows). Pass 3's `acc3-b-1` was the same; pass 1's
//   `accept-carets` a subset: dropped.
// - pass 3 `acc3-c-fence-live` (the stricter fence check: the host keeps the
//   name and the file, the peer an empty fence it cannot type in, the peer
//   naming test.md gets nothing), with pass 2's `acc2-c` steps that pass 3
//   lacked folded in (the host types inside its fence; a second fence
//   pasted). Pass 1's `accept-fence-live-edit` dropped (covered).
// - pass 1 `accept-fence-before` (the fence typed before the share).
// - pass 1 `accept-neighbours`, cut to what no later pass checks: the peer
//   finds none of the host's files by search, and a same-named note in
//   another folder stays the host's. Its peer-away, second-peer and reload
//   parts are `acc2-g`, `acc3-second-peer` and `acc3-reload`.
// - pass 1 `accept-settings-sides` (the host in the *global* settings file,
//   the peer in its own, back by search).
// - pass 2 `acc2-d-create` (the peer's "Create new file"). Pass 1's
//   `accept-peer-nav` was a subset: dropped.
// - pass 2 `acc2-g-peer-away` (the peer in its settings file; the status
//   words while the other side is away).
// - pass 3 `acc3-away30` (the host away past the liveness window, back at
//   once), with pass 2's `acc2-h-away-long` folded in (an /embed while
//   away, the peer away in its settings file): `acc2-h` dropped.
// - pass 3 `acc3-reload` (F5 at once after the peer's last key, three
//   rounds, and while the peer types), with a round after the host has
//   settled, split in three (`acc3-reload-*`, `acc3-reload-again-*`,
//   `acc3-reload-through-*`) and run with the editor's own windows (see
//   `caseReload`): it stands for pass 2's `acc2-e-reload` (a round eight seconds
//   later) and `acc2-e2-reload-timing-edit` (1.5-8 s later), both dropped,
//   and pass 1's `accept-host-reload`, a subset, dropped.
// - pass 3 `acc3-second-peer`, with pass 2's `acc2-f-two-peers` check that
//   each peer's words stand where it typed them: `acc2-f` dropped.
// - pass 3 `acc3-caret-commenter-*` and `acc3-first-keys-*`. The waits by
//   the clock in their names became states: `-settle3000` is `-settled`
//   (peer 2 idle and in step), `-after500` is `-after-carets` (the
//   newcomer draws the others), `-after1000`/`-after2000` are
//   `-after-settled`.
//
// No sleeps. Each step waits for the state it needs (lib.mjs: `idle`,
// `settled`, the test surface's `live.people`, carets, `beats`). A check
// that something did *not* reach the other side waits first for both sides
// to be idle and in step and, when the host has left the note, for the peer
// to see it away (the live channel is ordered: what was sent before `away`
// has arrived). The pages run `?timing=fast` (a 500 ms heartbeat, a 2 s
// liveness window), so "past the liveness window" is a few heartbeats
// counted, not thirty seconds.

import { typeKeys, clickAt, answered,
    sharedPair, textOf, markdownOf, statusOf, caretsOf, titleBarOf, openFile, sentence, waitFor, suggestionBarsOf, suggestedTextOf,
    joinByToolbar, shareNote, drawnCaretPositionsOf, caretPositionOf, idle, settled, stateOf, ready, fileOpen, openPage, slashEmbed, frames, drawn, selectionRead,
} from './lib.mjs'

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
/** Whether `page` counts another person as away (left the note for another file). */
const seesAway = async (page) => !!(await stateOf(page))?.live?.people.some((p) => p.away)

/** Every envelope the page's live session receives, recorded (a listener
 *  on its ports, acting on nothing; new ports looked for as they come). */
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

/** What each side shows now, logged, a shot of each (acceptance runs). */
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

/**
 * Before a check that something did not arrive: both sides idle and in step
 * (`settled`), and, when `away` names a side that left the note, the other
 * side told so (`away` on the ordered live channel comes after whatever was
 * sent before it).
 */
async function quiet(t, host, peer, { away = null } = {}) {
    if (away === 'host') await t.within(peer, () => seesAway(peer), 5000, 'the peer to see the host away')
    if (away === 'peer') await t.within(host, () => seesAway(host), 5000, 'the host to see the peer away')
    await t.settled([host, peer].filter(Boolean))
}

// ------------------------------------------------------------------------------
// Acting helpers (real input)
// ------------------------------------------------------------------------------

/** Click at the end of `locator`'s own text and type, as a person does:
 *  lib.mjs's `typeAt` takes the last text node, which can be another
 *  person's caret label drawn at the paragraph's end (then the click lands
 *  on the line above); this one skips the carets and suggestion bars. */
async function typeAt(page, locator, text) {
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
    // Held as a hand holds it: a press released in the same instant with
    // End right after it is lost in Chromium (no selectionchange; SESSION.md).
    await clickAt(page, x, y)
    await page.keyboard.press('End')
    await typeKeys(page, text)
}

const SCOPES = { device: /this device/, instance: /this editor/, everywhere: /everywhere/ }

/** The settings file by the title bar's settings mode: the field, Ctrl+A,
 *  `settings`, the *Settings* row if the mode did not open by itself, the
 *  scope stepped to `scope` (device, instance or everywhere), then
 *  *Open the settings file*. */
async function openSettingsFile(page, scope = 'device') {
    const field = page.locator('.mac-titlebar .cm-toolbar-input').first()
    await field.click()
    await page.keyboard.press('Control+KeyA')
    await typeKeys(page, 'settings')
    const openRow = page.locator('.cm-search-result-label', { hasText: /Open the settings file/ })
    const settingsRow = page.locator('.cm-search-result-label', { hasText: /^Settings$/ })
    // The field answers: the mode open by itself, or a Settings row.
    await waitFor(page, async () => (await openRow.count()) > 0 || (await settingsRow.count()) > 0, 10_000, 'the settings mode or its row')
    if (!(await openRow.count())) await settingsRow.first().click()
    await openRow.first().waitFor({ timeout: 5000 })
    const scopeRow = page.locator('.cm-search-result-label', { hasText: 'Change settings for' }).first()
    for (let i = 0; i < 4; i++) {
        const label = (await scopeRow.textContent().catch(() => '')) ?? ''
        if (SCOPES[scope].test(label)) break
        await scopeRow.click()
        // The row says the next scope.
        await waitFor(page, async () => ((await scopeRow.textContent().catch(() => '')) ?? '') !== label, 3000, 'the scope to change')
    }
    const label = await openRow.first().textContent()
    await openRow.first().click()
    await waitFor(page, async () => /\.settings\//.test((await fileOf(page)) ?? ''), 10_000, 'a settings file to open')
    await idle(page)
    return label
}

/** Type at the end of the settings file (the code editor that fills the
 *  page). */
async function typeInSettings(page, text) {
    const content = page.locator('.ezco-mde-code-host .cm-content, .cm-content[contenteditable="true"]').first()
    await content.click()
    await frames(page)
    await page.keyboard.press('Control+End')
    await page.keyboard.press('Enter')
    await typeKeys(page, text)
}

/** After `locator`'s block: Enter, `/embed`, the URL, Enter; until the
 *  embed is in and the editor idle. */
async function embedAfter(t, page, locator, url, tag) {
    await typeAt(page, locator, '')
    await page.keyboard.press('Enter')
    await slashEmbed(page, url)
    await idle(page)
    await t.shot(page, `${tag}-done`)
}

/** The title bar: Ctrl+A, `text`; the rows offered once they answer it (a
 *  row naming the text, or for `/` any row). */
async function searchRows(page, text) {
    await page.locator('.mac-titlebar .cm-toolbar-input').first().click()
    await page.keyboard.press('Control+KeyA')
    await typeKeys(page, text)
    const want = text.replace(/\/$/, '').toLowerCase()
    // The list answers what was typed (rows, or rightly none).
    await answered(page)
    await frames(page)
    return (await titleBarOf(page)).rows
}

/** A third context: a second peer joining by its title bar. */
async function secondPeer(t, peer, link) {
    const page = await t.side('peer2')
    await joinByToolbar(page, link)
    t._peer2page = page
    return page
}

/**
 * The host in a context of the scenario's own, for the scenarios that
 * reload it: the runner's sides write the demo's seed files again on every
 * load (a reload's too), which would put `sharing.md` back as seeded under a
 * live note. A bare context (`t.newContext()`) has no such script; the page
 * gets the scenario's timing and waits until ready (`openPage`).
 */
async function ownHost(t) {
    const context = await t.newContext()
    return openPage(context, t.address('?ws'), { withText: true })
}

/** Whether `viewer` draws `actor`'s caret where the actor's own caret is
 *  (that position, or it less the suggested text the actor holds and the
 *  viewer does not, either way). */
async function caretAgrees(viewer, actor) {
    const own = await caretPositionOf(actor)
    const drawnAt = await drawnCaretPositionsOf(viewer)
    const delta = (await textOf(actor)).length - (await textOf(viewer)).length
    return drawnAt.some((d) => Math.abs(d - own) <= 1 || Math.abs(d - (own - delta)) <= 1 || Math.abs(d - (own + delta)) <= 1) ? { own, drawnAt } : null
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

/** Until `page`'s session has beaten past the liveness window (its length
 *  in heartbeats, and two more): what "away a while" means, counted. */
async function pastTheLivenessWindow(page) {
    const fast = new URL(page.url()).searchParams.get('timing') === 'fast'
    const { heartbeat, liveFor } = fast ? { heartbeat: 500, liveFor: 2000 } : { heartbeat: 10_000, liveFor: 30_000 }
    const n = Math.ceil(liveFor / heartbeat) + 2
    const from = (await stateOf(page)).live.beats
    await waitFor(page, async () => (await stateOf(page)).live.beats >= from + n, heartbeat * (n + 4), `${n} heartbeats`)
}

// ------------------------------------------------------------------------------
// (a) The maintainer's 5b sequence, exactly, then the neighbours (pass 2)
// ------------------------------------------------------------------------------

// The maintainer's sequence runs with the editor's own windows (`timing:
// 'real'`): it fits in the 30 s liveness window, as the maintainer's did.
// The host away past the window is its own scenario (`acc2-a-5b-away-past`).
const caseA = (rights) => ({
    name: `acc2-a-5b-${rights}`,
    tags: ['accept', 'live-boundary', '5b'],
    timing: 'real',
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
        await t.settled([host, peer])
        await look(t, 'a1-suggested')
        const peerNote = squash(await allTextOf(peer))
        const away = []
        const peerHolds = async (what, { hostAway = true } = {}) => {
            await quiet(t, host, peer, { away: hostAway ? 'host' : null })
            t.eq(squash(await allTextOf(peer)), peerNote, `the peer's note exactly as it was (${what})`)
            if (hostAway) {
                await t.within(peer, async () => (await visibleCarets(peer)).length === 0, 3000, `no host caret on the peer (${what})`)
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
        await fileOpen(host, 'test.md')
        const awayWords = async (name) => {
            await quiet(t, host, peer, { away: 'host' })
            const l = await look(t, name)
            t.expect(/elsewhere/.test(l.peer.status ?? ''), `h: the peer's status says the host is elsewhere (${name}: ${l.peer.status})`)
            t.eq(l.peer.avatars, [], `the peer shows no host avatar while the host is in another file (${name})`)
        }
        await awayWords('a4-host-opened-test')
        const mark = `hostscratch${rnd()}`
        away.push(mark)
        const first = host.locator('.ezco-mde-body > p').first()
        await typeAt(host, first, ' ' + mark)
        await idle(host)
        await awayWords('a4-host-typed-test')
        await embedAfter(t, host, first, YT1, 'a4-embed1')
        await peerHolds('host embedded once')
        await awayWords('a4-host-embedded-once')
        t.step('host: a second embed in a row, then one in a list item')
        await host.keyboard.press('Enter')
        await slashEmbed(host, YT2)
        await idle(host)
        const li = host.locator('.ezco-mde-body li p').first()
        if (await li.count()) await embedAfter(t, host, li, YT3, 'a5-embed-li')
        t.log('host test.md tail', JSON.stringify((await markdownOf(host)).slice(0, 400)))
        away.push('dQw4w9WgXcQ', '9bZkp7q19f0', 'jNQXAC9IVRw')
        await peerHolds('host embedded thrice')
        await look(t, 'a6-host-embedded')

        t.step('peer types while the host is away')
        const said2 = sentence('peer-away')
        await typeAt(peer, peer.locator('.ezco-mde-body li p').last(), said2)
        await quiet(t, host, peer, { away: 'host' })
        // The peer writes the file while the host is away (it is the one
        // writer left): its save over the host's last version once took the
        // file back into the note and deleted these words on every side.
        t.expect((await allTextOf(peer)).includes(said2.trim()), 'the peer keeps its own words, written to the file')
        t.expect(!(await allTextOf(host)).includes(said2.trim()), 'the host\'s test.md does not receive the peer\'s words')
        t.expect((await allTextOf(peer)).includes(said2.trim()), 'the peer still holds the words it typed while the host was away')
        t.eq((await visibleCarets(host)).length, 0, 'no peer caret drawn in test.md')
        await look(t, 'a7-peer-typed-away')

        t.step('the wire: nothing of the other files reached the peer')
        const got = await envelopesOf(peer)
        t.log('envelopes', JSON.stringify(got.map((e) => `${e.t}:${e.doc}`)))
        t.expect(got.length > 0, 'the peer heard its live connection')
        for (const w of [...away, 'youtube', 'youtu.be', '.settings/']) t.expect(!got.some((e) => e.body.includes(w)), `"${w}" in no envelope the peer received`)
        t.log('docs named in envelopes', JSON.stringify([...new Set(got.map((e) => e.doc))]))

        t.step('host comes back to sharing.md by the title bar')
        await openFile(host, 'sharing.md')
        await t.within(host, async () => (await fileOf(host)) === 'sharing.md', 10_000, 'sharing.md open again')
        await t.within(host, () => liveOf(host), 8000, 'the host live again by itself')
        await t.within(host, async () => (await allTextOf(host)).includes(said.trim()) && (await allTextOf(host)).includes(said2.trim()), 8000, 'both of the peer\'s sentences on the host')
        await bothCarets(t, host, peer, 8000, 'carets back both ways')
        await t.within(host, () => caretBy(host, said2.trim()), 5000, 'the host draws the peer\'s caret right after the peer\'s last words')
        t.expect((await allTextOf(peer)).includes(said.trim()) && (await allTextOf(peer)).includes(said2.trim()), 'the peer still holds both of its sentences')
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

/**
 * The host away from the note past the liveness window (counted in
 * heartbeats, fast timing), the peer types meanwhile, the host comes back:
 * the peer still holds its words, and the host gets them and the peer's
 * caret. (The critic's cut-down repro of `acc2-a-5b-edit`'s failure; an
 * editor bug, fixed on live-fixes: this fails until it lands.)
 */
const caseAwayPast = (rights) => ({
    name: `acc2-a-5b-away-past-${rights}`,
    tags: ['accept', 'live-boundary', '5b', 'liveness'],
    async run(t) {
        const { host, peer } = await sharedPair(t, rights)
        await t.within(peer, async () => (await stateOf(peer)).live?.ready && (await stateOf(host)).live?.people.length === 1, 10_000, 'both live')
        await t.settled([host, peer])
        t.step('the host opens test.md')
        await openFile(host, 'test.md')
        await fileOpen(host, 'test.md')
        await t.within(peer, async () => (await stateOf(peer)).live.people.some((p) => p.away), 10_000, 'the peer sees the host away')
        t.step('past the liveness window')
        await pastTheLivenessWindow(peer)
        t.step('the peer types while the host is away')
        const said = sentence('away-past')
        await typeAt(peer, peer.locator('.ezco-mde-body li p').last(), said)
        await idle(peer)
        t.expect((await allTextOf(peer)).includes(said.trim()), 'the peer still holds the words it typed')
        t.step('the host comes back')
        await openFile(host, 'sharing.md')
        await fileOpen(host, 'sharing.md')
        await t.within(host, async () => (await allTextOf(host)).includes(said.trim()), 10_000, 'the peer\'s words on the host when it comes back')
        await t.within(host, () => caretBy(host, said.trim()), 5000, 'the host draws the peer\'s caret after them')
        await t.settled([host, peer])
        t.expect((await allTextOf(peer)).includes(said.trim()), 'the peer still holds its words after the host is back')
    },
})

// ------------------------------------------------------------------------------
// (b) Item 1: the join settles, both live, both carets; the caret follows
// (pass 2)
// ------------------------------------------------------------------------------

const caseB = (rights) => ({
    name: `acc2-b-1-${rights}`,
    tags: ['accept', 'live-boundary', '1'],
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
        await t.within(peer, async () => /live/.test((await statusOf(peer)) ?? '') && /live/.test((await statusOf(host)) ?? ''), 5000, 'both statuses say live')
        const l = await look(t, 'b0-settled')
        for (const side of ['host', 'peer']) {
            t.expect(/live/.test(l[side].status ?? ''), `${side}: status says live (${l[side].status})`)
            t.expect(l[side].live, `${side}: live`)
        }
        t.eq(l.peer.field, 'sharing.md', 'the peer\'s field names the note')
        // The dropdown, opened again: no "Joining…" left.
        await peer.locator('.mac-titlebar .cm-toolbar-input').first().click()
        await answered(peer)
        await frames(peer)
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
            await typeKeys(peer, said.slice(i, i + 6))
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
        await typeKeys(peer, nl)
        await t.within(host, () => caretBy(host, nl), 3000, 'host draws the caret right after the peer\'s new line')
        // The split the peer made shows as a split on the host.
        await t.settled([host, peer])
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
// (pass 3, with pass 2's steps inside the fence and a pasted second fence)
// ------------------------------------------------------------------------------
//
// The host's own note must keep the fence's name (in its Markdown, at once
// and after a trip to test.md) and show the file; the peer gets a fence with
// the name, empty, that it cannot type in.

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
    tags: ['accept', 'live-boundary', '5b', 'fence'],
    async run(t) {
        const { host, peer } = await sharedPair(t, rights)
        t._host = host
        t._peer = peer
        await bothCarets(t, host, peer)
        await recordEnvelopes(peer)
        const leaks = async (what, away = null) => {
            await quiet(t, host, peer, { away })
            const seen = await peer.evaluate(() => document.querySelector('.ezco-mde-body').innerText + '\n' + window.editor.storage.markdown.getMarkdown())
            const env = (await envelopesOf(peer)).map((e) => e.body).join('\n')
            for (const s of FENCE_SECRETS) {
                t.expect(!seen.includes(s), `${what}: "${s}" not on the peer's screen or Markdown`)
                t.expect(!env.includes(s), `${what}: "${s}" in no envelope to the peer`)
            }
        }
        const hostKeeps = async (what) => {
            // The block has read its file (the editor idle: no block loading).
            await idle(host)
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
        await typeKeys(host, '```' + FENCE_FILE)
        await host.keyboard.press('Enter')
        await t.within(host, async () => (await markdownOf(host)).includes('```' + FENCE_FILE), 5000, 'the fence in the host\'s note')
        await t.within(peer, async () => (await fencesOf(peer)).length >= 1, 5000, 'the fence on the peer')
        await hostKeeps('typed')
        await leaks('fence typed')
        const pf = await fencesOf(peer)
        t.log('peer fences', JSON.stringify(pf))
        t.log('peer md tail', JSON.stringify((await markdownOf(peer)).slice(-120)))
        t.expect(pf.length >= 1, 'the peer has a fence')
        t.expect(pf.every((f) => f.code.trim() === ''), 'the peer\'s fence is empty')
        t.expect(pf.some((f) => f.around.includes(FENCE_FILE)) || (await markdownOf(peer)).includes(FENCE_FILE), 'the peer\'s fence is named src/demo/sharing.ts')
        await look(t, 'c1-fence-typed')

        t.step('host types inside its fence (pass 2)')
        const inFence = `hostinfence${rnd()}`
        const hostCode = host.locator('.ezco-mde-body .cm-content').last()
        await hostCode.click()
        await frames(host)
        await host.keyboard.press('Control+End')
        await typeKeys(host, `// ${inFence}`)
        await idle(host)
        await leaks('host typed in its fence')
        t.log('peer has host fence text', squash(await markdownOf(peer)).includes(inFence), 'in envelopes', (await envelopesOf(peer)).some((e) => e.body.includes(inFence)))
        await look(t, 'c1b-host-typed-in-fence')

        t.step('host types in item 3 after the fence')
        const after = ` afterfence${rnd()}`
        await typeAt(host, host.locator('.ezco-mde-body li p').last(), after)
        await t.within(peer, async () => (await textOf(peer)).includes(after.trim()), 5000, 'the peer gets the host\'s words typed after the fence exists')
        await hostKeeps('after typing past it')
        await leaks('after the fence')
        await look(t, 'c2-after-fence')

        t.step('host pastes a second fence naming the same file, on a new paragraph (pass 2)')
        await typeAt(host, host.locator('.ezco-mde-body li p').last(), '')
        await host.keyboard.press('Enter')
        await host.keyboard.press('Enter')
        const pasted = '```' + FENCE_FILE + '\n```\n'
        const before = await host.locator('.ezco-mde-body .cm-content').count()
        const ok = await host.evaluate((x) => navigator.clipboard.writeText(x).then(() => true, () => false), pasted).catch(() => false)
        t.log('clipboard written', ok)
        if (ok) await host.keyboard.press('Control+KeyV')
        else await host.keyboard.insertText(pasted)
        await waitFor(host, async () => (await host.locator('.ezco-mde-body .cm-content').count()) > before, 5000, 'the pasted fence').catch((e) => t.log(e.message))
        await idle(host)
        t.log('host fences', await host.locator('.ezco-mde-body .cm-content').count(), 'peer fences', await peer.locator('.ezco-mde-body .cm-content').count())
        await leaks('fence pasted')
        await look(t, 'c2b-fence-pasted')

        t.step('peer clicks into its fence and types (read-only expected)')
        const cm = peer.locator('.ezco-mde-body .cm-content').first()
        if (await cm.count()) {
            const beforePeer = await fencesOf(peer)
            await cm.click()
            const w = `peerinfence${rnd()}`
            await typeKeys(peer, w)
            await drawn(peer)
            await quiet(t, host, peer)
            const now = await fencesOf(peer)
            t.log('peer fences after typing', JSON.stringify(now))
            t.expect(!now.some((f) => f.code.includes(w)), 'the peer cannot type into the fence of a file it was not given')
            t.expect(!(await host.evaluate(() => document.querySelector('.ezco-mde-body').innerText)).includes(w), 'nothing the peer typed there reaches the host')
            t.log('peer fence editable before', JSON.stringify(beforePeer.map((f) => f.editable)))
            await look(t, 'c3-peer-in-fence')
        } else t.expect(false, 'the peer has a code editor for the fence')

        t.step('host goes to test.md and back')
        await openFile(host, 'test.md')
        await fileOpen(host, 'test.md')
        const testBits = await host.evaluate(() => { const x = window.editor.getText().replace(/\s+/g, ' '); return [x.slice(200, 240), x.slice(2000, 2040), x.slice(9000, 9040)] })
        t.log('test.md samples', JSON.stringify(testBits))
        await t.shot(host, 'c4-host-in-test')
        await openFile(host, 'sharing.md')
        await fileOpen(host, 'sharing.md')
        await t.within(host, () => liveOf(host), 8000, 'the host live again')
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
            await typeKeys(peer, 'test.md')
            // The fence's list answers the name typed (its panel's search
            // state, codeblock's data-searching/data-answered).
            await waitFor(peer, () => peer.evaluate(() => {
                const input = document.querySelector('.ezco-mde-body .cm-toolbar-input')
                const panel = input?.closest('.cm-toolbar-panel')
                return !!panel && panel.dataset.searching !== 'true' && panel.dataset.answered === input.value
            }), 5000, 'the fence\'s list to answer the name')
            t.log('peer fence name rows', JSON.stringify(await peer.evaluate(() => [...document.querySelectorAll('.ezco-mde-body .cm-search-results > *')].map((r) => r.textContent.trim()))))
            await t.shot(peer, 'c6-peer-names-test')
            await peer.keyboard.press('Enter')
            await idle(peer)
            await quiet(t, host, peer)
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
// The fence typed before the share (pass 1)
// ------------------------------------------------------------------------------

const fenceBefore = (rights) => ({
    name: `accept-fence-before-${rights}`,
    tags: ['accept', 'live-boundary', 'fence'],
    async run(t) {
        const FILE = 'src/demo/sharing.ts'
        const SECRET = 'memoryVfs, type Transport'
        const host = await t.host()
        t._host = host
        t.step('host types a fence naming src/demo/sharing.ts, before sharing')
        await typeAt(host, host.locator('.ezco-mde-body li p').last(), '')
        await host.keyboard.press('Enter')
        await host.keyboard.press('Enter')
        await typeKeys(host, '```' + FILE)
        await host.keyboard.press('Enter')
        await t.within(host, async () => (await markdownOf(host)).includes('```' + FILE), 5000, 'the fence in the host\'s note')
        await idle(host)
        await t.shot(host, 'host-fence-typed')
        t.log('host md tail', JSON.stringify((await markdownOf(host)).slice(-200)))
        t.log('host shows the file', await host.evaluate((s) => document.querySelector('.ezco-mde-body').innerText.includes(s), SECRET))
        const peer = await t.peer()
        t._peer = peer
        const link = await shareNote(host, rights)
        await host.keyboard.press('Escape')
        await joinByToolbar(peer, link)
        await t.within(peer, async () => (await markdownOf(peer)).includes(FILE), 8000, 'the fence (its name) on the peer')
        await t.settled([host, peer])
        await look(t, 'joined')
        const peerSees = await peer.evaluate((s) => document.querySelector('.ezco-mde-body').innerText.includes(s) || window.editor.storage.markdown.getMarkdown().includes(s), SECRET)
        t.log('peer md tail', JSON.stringify((await markdownOf(peer)).slice(-200)))
        t.expect(!peerSees, `the peer never sees ${FILE}'s lines (a file it was not given)`)
        if (rights === 'edit') {
            t.step('the peer clicks into the fence and types')
            const cm = peer.locator('.ezco-mde-body .cm-content').last()
            if (await cm.count()) {
                await cm.click()
                await peer.keyboard.press('Control+End')
                await typeKeys(peer, '// peerinfence')
                await idle(peer)
                await t.settled([host, peer])
                await look(t, 'peer-typed-in-fence')
                t.expect(!(await peer.evaluate((s) => document.querySelector('.ezco-mde-body').innerText.includes(s), SECRET)), `still none of ${FILE}'s lines on the peer`)
            }
        }
    },
})

// ------------------------------------------------------------------------------
// The neighbours no later pass checks (pass 1, cut)
// ------------------------------------------------------------------------------

/** Create a note by the title bar: its path typed, "Create new file".
 *  Whether the command was offered. */
async function createNote(page, name) {
    await page.locator('.mac-titlebar .cm-toolbar-input').first().click()
    await page.keyboard.press('Control+KeyA')
    await typeKeys(page, name)
    const row = page.locator('.cm-search-result-label', { hasText: `Create new file "${name}"` }).first()
    const offered = await row.waitFor({ timeout: 10_000 }).then(() => true, () => false)
    if (!offered) {
        createNote.rows = (await titleBarOf(page)).rows
        await page.keyboard.press('Escape')
        return false
    }
    await row.click()
    await fileOpen(page, name)
    return true
}

const neighbours = (rights) => ({
    name: `accept-neighbours-${rights}`,
    tags: ['accept', 'live-boundary', 'neighbours'],
    async run(t) {
        const { host, peer } = await sharedPair(t, rights)
        t._host = host
        t._peer = peer
        await bothCarets(t, host, peer)
        await look(t, 'settled')

        t.step('peer looks for the host\'s files')
        const r1 = await searchRows(peer, 'README')
        t.log('peer search README', JSON.stringify(r1))
        t.expect(!r1.some((r) => /README\.md|no marks/.test(r) && !/Create|Save|Rename/.test(r)), 'the peer finds none of the host\'s files (README.md)')
        await t.shot(peer, 'peer-search-readme')
        const r2 = await searchRows(peer, 'settings')
        t.log('peer search settings', JSON.stringify(r2))
        t.expect(!r2.some((r) => /\.settings\/theo/.test(r)), 'the peer finds no host settings file')
        await t.shot(peer, 'peer-search-settings')
        await peer.keyboard.press('Escape')

        t.step('a same-named note in another folder (host)')
        const sameName = `docs-${rnd()}/sharing.md`
        const made = await createNote(host, sameName)
        if (!made) t.log(`host rows for ${sameName}`, JSON.stringify(createNote.rows), 'field', (await titleBarOf(host)).field)
        t.expect(made, 'the host may make a note of its own')
        const smark = `samename${rnd()}`
        await host.locator('.ezco-mde-body').first().click()
        await selectionRead(host)
        await typeKeys(host, smark)
        await quiet(t, host, peer, { away: 'host' })
        const l = await look(t, 'host-in-same-name')
        t.expect(!(await textOf(peer)).includes(smark), 'same name: the peer never shows docs/sharing.md\'s words')
        t.expect(!l.peer.carets.some((c) => c.visible), 'same name: the peer draws no host caret')
        t.expect(!l.host.carets.some((c) => c.visible), 'same name: the host draws no peer caret in docs/sharing.md')

        t.step('peer types while the host is in the same-named note')
        const ps = sentence('peer-sn')
        await typeAt(peer, peer.locator('.ezco-mde-body li p').last(), ps)
        await quiet(t, host, peer, { away: 'host' })
        t.expect(!(await textOf(host)).includes(ps.trim().slice(0, 15)) && !(await suggestedTextOf(host)).includes(ps.trim().slice(0, 15)), 'same name: the host\'s docs/sharing.md does not receive the peer\'s words')
        await look(t, 'peer-typed-host-in-same-name')

        t.step('host back to the shared note')
        await openFile(host, 'sharing.md')
        await t.within(host, async () => ((await textOf(host)) + (await suggestedTextOf(host))).includes(ps.trim().slice(0, 15)), 8000, 'host back: the peer\'s words are in the shared note')
        await look(t, 'host-back-from-same-name')
        t.expect(!(await textOf(peer)).includes(smark), 'host back: the peer still never shows docs/sharing.md\'s words')
    },
})

// ------------------------------------------------------------------------------
// The host in the global settings file, the peer in its own (pass 1)
// ------------------------------------------------------------------------------

const settingsSides = (rights) => ({
    name: `accept-settings-sides-${rights}`,
    tags: ['accept', 'live-boundary', '5b'],
    async run(t) {
        const { host, peer, link } = await sharedPair(t, rights)
        t._host = host
        t._peer = peer
        await bothCarets(t, host, peer)
        const said = sentence('peer')
        await typeAt(peer, peer.locator('.ezco-mde-body li p').first(), said)
        await t.within(host, async () => (await allTextOf(host)).includes(said.trim().slice(0, 15)), 6000, 'the host shows the peer\'s words')
        await t.settled([host, peer])
        const base = await textOf(peer)

        t.step('host opens the global settings file')
        const label = await openSettingsFile(host, 'everywhere')
        t.log('host opened', label)
        const secret = `# globalsecret${rnd()}`
        await typeInSettings(host, secret)
        await quiet(t, host, peer, { away: 'host' })
        let l = await look(t, 'host-global-typed')
        t.expect((await textOf(peer)) === base, 'host in the global settings: the peer\'s note unchanged')
        t.expect(!(await markdownOf(peer)).includes(secret.slice(2)), 'host in the global settings: nothing of it reaches the peer')
        t.expect(!l.peer.carets.some((c) => c.visible), 'host in the global settings: the peer draws no caret of the host')
        await openFile(host, 'sharing.md')
        await fileOpen(host, 'sharing.md')
        await t.within(host, () => liveOf(host), 8000, 'the host live again')
        await look(t, 'host-back')

        t.step('peer opens its own settings file')
        const plabel = await openSettingsFile(peer)
        t.log('peer opened', plabel)
        const psecret = `# peersecret${rnd()}`
        await typeInSettings(peer, psecret)
        await quiet(t, host, peer, { away: 'peer' })
        l = await look(t, 'peer-in-settings')
        t.expect(!l.host.carets.some((c) => c.visible), 'peer in its settings: the host draws no caret of the peer')
        t.expect(!(await markdownOf(host)).includes(psecret.slice(2)), 'peer in its settings: nothing of it reaches the host')

        t.step('host types while the peer is in its settings')
        const hs = sentence('host')
        await typeAt(host, host.locator('.ezco-mde-body li p').nth(1), hs)
        await idle(host)
        await look(t, 'host-typed-peer-in-settings')

        t.step('peer comes back (title bar search, else the link again)')
        const rows = await searchRows(peer, 'sharing')
        t.log('peer rows for sharing', JSON.stringify(rows))
        await t.shot(peer, 'peer-search-sharing')
        const found = peer.locator('.cm-search-result-label', { hasText: /^sharing\.md/ })
        if (await found.count()) {
            await found.first().click()
            t.log('peer back by the search')
        } else {
            t.expect(false, 'the peer finds the shared note by name in its title bar to go back')
            await peer.keyboard.press('Escape')
            await joinByToolbar(peer, link)
            t.log('peer back by pasting the link again')
        }
        await t.within(peer, async () => (await textOf(peer)).includes(hs.trim().slice(0, 15)), 8000, 'the peer, back, shows what the host typed meanwhile')
        await bothCarets(t, host, peer, 8000, 'carets both ways again')
        await look(t, 'peer-back')
        t.expect((await allTextOf(host)).includes(said.trim().slice(0, 15)), 'peer back: its earlier suggestion still on the host')
        t.expect((await allTextOf(peer)).includes(said.trim().slice(0, 15)), 'peer back: its earlier words still on the peer')
    },
})

// ------------------------------------------------------------------------------
// (d) The peer's "Create new file" from the title bar (pass 2)
// ------------------------------------------------------------------------------

const caseD = (rights) => ({
    name: `acc2-d-create-${rights}`,
    tags: ['accept', 'live-boundary', '5b'],
    async run(t) {
        const { host, peer } = await sharedPair(t, rights)
        t._host = host
        t._peer = peer
        await bothCarets(t, host, peer)
        const hostBase = squash(await allTextOf(host))
        const name = `peer-own-${rnd()}.md`

        t.step('peer types a new name in the title bar')
        const rows = await searchRows(peer, name)
        t.log('rows', JSON.stringify(rows))
        await t.shot(peer, 'd1-rows')
        const offers = rows.filter((r) => /Create new file|Save as|Rename to|Delete/.test(r))
        if (rights === 'comment') {
            t.eq(offers, [], 'Can comment: no Create / Save as / Rename / Delete offered')
            t.step('commenter presses Enter on the typed name anyway')
            await peer.keyboard.press('Enter')
            await idle(peer)
            const l = await look(t, 'd2-comment-enter')
            t.log('after Enter: file', l.peer.file, 'field', l.peer.field)
            t.step('commenter clicks into the note and types')
            const w = `commenterafter${rnd()}`
            await typeAt(peer, peer.locator('.ezco-mde-body li p').first(), ' ' + w)
            await quiet(t, host, peer)
            const fieldNow = (await titleBarOf(peer)).field
            const reached = (await allTextOf(host)).includes(w)
            t.log('field', fieldNow, 'reached host', reached)
            t.expect(!reached || fieldNow === 'sharing.md', 'what the commenter types reaches the shared note only while its field names sharing.md')
            await look(t, 'd3-comment-typed')
            // The palette too: no file commands.
            await peer.locator('.mac-titlebar .cm-toolbar-input').first().click()
            await peer.keyboard.press('Control+KeyA')
            await peer.keyboard.press('Backspace')
            await answered(peer)
            await frames(peer)
            const empty = (await titleBarOf(peer)).rows
            t.log('commenter rows, empty field', JSON.stringify(empty))
            t.expect(!empty.some((r) => /Delete|Rename|Save as|Create new/.test(r)), 'Can comment: the empty field offers no file commands either')
            await t.shot(peer, 'd4-comment-empty-field')
            await peer.keyboard.press('Escape')
            return
        }
        t.expect(offers.some((r) => r.includes('Create new file')), 'Can edit: Create new file offered')
        await peer.locator('.cm-search-result-label', { hasText: `Create new file "${name}"` }).first().click()
        // The file made and open (or not, with a notice): the field names
        // it and the editor is idle.
        await waitFor(peer, async () => (await titleBarOf(peer)).field === name || (await fileOf(peer)) === name, 5000, 'the new file named').catch((e) => t.log(e.message))
        await idle(peer)
        await look(t, 'd2-created')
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
        await selectionRead(peer)
        await peer.keyboard.press('Control+End')
        await typeKeys(peer, w)
        await quiet(t, host, peer, { away: opened ? 'peer' : null })
        const fieldNow = (await titleBarOf(peer)).field
        const reached = (await allTextOf(host)).includes(w)
        t.log('typed; field', fieldNow, 'file', await fileOf(peer), 'reached host', reached)
        t.expect(!(reached && fieldNow !== 'sharing.md'), 'nothing typed reaches the shared note while the field names another file')
        if (fieldNow !== 'sharing.md') t.eq((await visibleCarets(host)).length, 0, 'the host draws no caret of a peer in another file')
        await look(t, 'd3-typed')

        t.step('host types meanwhile; peer\'s other note gets nothing')
        const hs = sentence('host')
        await typeAt(host, host.locator('.ezco-mde-body li p').nth(1), hs)
        await quiet(t, host, peer)
        if ((await titleBarOf(peer)).field !== 'sharing.md') t.expect(!(await textOf(peer)).includes(hs.trim()), 'the peer\'s own note does not receive the host\'s words')
        await look(t, 'd4-host-typed')

        t.step('peer goes back to sharing.md by name')
        const back = await searchRows(peer, 'sharing')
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
// (g) The peer leaves to its own settings file, and finds the note by name;
// (h) the status words while the other side is away (pass 2)
// ------------------------------------------------------------------------------

const caseG = (rights) => ({
    name: `acc2-g-peer-away-${rights}`,
    tags: ['accept', 'live-boundary', 'away'],
    async run(t) {
        const { host, peer } = await sharedPair(t, rights)
        t._host = host
        t._peer = peer
        await bothCarets(t, host, peer)
        await t.within(peer, async () => /live/.test((await statusOf(peer)) ?? '') && /live/.test((await statusOf(host)) ?? ''), 5000, 'both statuses say live')
        const l0 = await look(t, 'g0-settled')
        const said = sentence('peer')
        await typeAt(peer, peer.locator('.ezco-mde-body li p').first(), said)
        await t.within(host, async () => (await allTextOf(host)).includes(said.trim()), 6000, 'host shows the peer\'s words')

        t.step('peer opens its own settings file and types')
        const label = await openSettingsFile(peer, 'device')
        t.log('peer opened', label, await fileOf(peer))
        const psecret = `peersecret${rnd()}`
        await typeInSettings(peer, `# ${psecret}`)
        await quiet(t, host, peer, { away: 'peer' })
        await t.within(host, async () => (await visibleCarets(host)).length === 0, 3000, 'host draws no caret of the peer in its settings')
        const l1 = await look(t, 'g1-peer-in-settings')
        t.expect(!(await markdownOf(host)).includes(psecret), 'nothing of the peer\'s settings reaches the host')
        t.log('h: host status while the peer is away:', l1.host.status, '| before:', l0.host.status)
        t.expect(l1.host.status !== l0.host.status, `h: the host's status words change while the peer is elsewhere (${l1.host.status})`)

        t.step('host types meanwhile')
        const hs = sentence('host')
        await typeAt(host, host.locator('.ezco-mde-body li p').nth(1), hs)
        await idle(host)
        await look(t, 'g2-host-typed')

        t.step('peer finds sharing.md by name in its title bar')
        const rows = await searchRows(peer, 'sharing')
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
        const browse = await searchRows(peer, '/')
        t.log('peer browse rows', JSON.stringify(browse))
        await t.shot(peer, 'g5-browse')
        await peer.keyboard.press('Escape')

        t.step('h: host away in another note; the peer\'s status')
        await openFile(host, 'test.md')
        await fileOpen(host, 'test.md')
        await quiet(t, host, peer, { away: 'host' })
        const l2 = await look(t, 'g6-host-away')
        t.log('h: peer status while host away:', l2.peer.status, '| settled:', l0.peer.status)
        t.expect(l2.peer.status !== l0.peer.status, `h: the peer's status words change while the host is elsewhere (${l2.peer.status})`)
        await openFile(host, 'sharing.md')
        await bothCarets(t, host, peer, 8000, 'host back: carets both ways')
        const l3 = await look(t, 'g7-host-back')
        t.log('h: statuses back', l3.host.status, '|', l3.peer.status)
    },
})

// ------------------------------------------------------------------------------
// The host away past the liveness window doing nothing, an /embed while
// away, back at once; the peer away in its settings file (pass 3, with pass
// 2's `acc2-h`)
// ------------------------------------------------------------------------------

const caseAway = (rights) => ({
    name: `acc3-away30-${rights}`,
    tags: ['accept', 'live-boundary', 'away'],
    async run(t) {
        const { host, peer } = await sharedPair(t, rights)
        t._host = host
        t._peer = peer
        await bothCarets(t, host, peer)
        const l0 = await look(t, 'w0-settled')
        // What the peer shows of an absent host: elsewhere, no avatar, no caret.
        const elsewhere = async (page) => /elsewhere/.test((await statusOf(page)) ?? '') && (await avatarsOf(page)).length === 0 && (await visibleCarets(page)).length === 0
        const check = async (page, what) => {
            const ok = await elsewhere(page)
            t.expect(ok, `${what}: says elsewhere, no avatar, no caret (status ${await statusOf(page)}, avatars ${(await avatarsOf(page)).length}, carets ${(await visibleCarets(page)).length})`)
        }

        t.step('host opens test.md and stays past the liveness window')
        await openFile(host, 'test.md')
        await fileOpen(host, 'test.md')
        await t.within(peer, () => elsewhere(peer), 5000, 'the peer says the host is elsewhere')
        // (Pass 3 sampled every 2 s for 30 s, the liveness window then; the
        // heartbeats are counted past the window instead.)
        await pastTheLivenessWindow(peer)
        await check(peer, 'the host away past the liveness window, the peer')
        t.log('peer status settled:', l0.peer.status, '| away:', await statusOf(peer))
        await look(t, 'w1-away')

        t.step('host does an /embed in test.md (pass 2)')
        const first = host.locator('.ezco-mde-body > p').first()
        await embedAfter(t, host, first, YT1, 'w1b-embed')
        await quiet(t, host, peer, { away: 'host' })
        await check(peer, 'after an /embed in test.md, the peer')
        await typeAt(host, first, ' plain')
        await quiet(t, host, peer, { away: 'host' })
        await check(peer, 'after typing in test.md, the peer')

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

        t.step('the peer away in its settings file past the liveness window (pass 2)')
        await openSettingsFile(peer, 'device')
        await t.within(host, () => elsewhere(host), 5000, 'the host says the peer is elsewhere')
        await pastTheLivenessWindow(host)
        await check(host, 'the peer away past the liveness window, the host')
        await look(t, 'w4-peer-away')
    },
})

// ------------------------------------------------------------------------------
// The host reloads at once after the peer's last key, once settled, and
// while the peer types (pass 3, standing for pass 2's `acc2-e`/`acc2-e2`)
// ------------------------------------------------------------------------------

/** F5 as a person presses it. Playwright's keys go to the page, not the
 *  browser's own shortcuts, so a press may not reload; then `reload()`,
 *  and the log says which. */
/** F5, at once: the page reloaded the moment it is called (the browser's
 *  own reload: a headless browser's F5 key reloads nothing, and waiting to
 *  see whether it did put a clock wait before every reload and made the
 *  "F5 at once after the last key" rounds late). Until the new document is
 *  committed; the caller waits for what it needs after. */
async function pressF5(page) {
    await page.reload({ waitUntil: 'commit' })
    return 'reload()'
}

// The host's reload runs with the editor's own windows (`timing: 'real'`):
// what it proves is a reload inside the liveness window (an F5 takes a
// second or two, the window is thirty). With `?timing=fast` (a 2 s window)
// a reload outlasts the window, the peer takes over writing the note, and
// the host comes back to "changed elsewhere": that is the editor's writer
// handover after a host away past the window, recorded by
// `acc2-a-5b-edit` (it fails there in fast and in real time alike), not a
// reload's race. Split in three so each stays near the 20 s budget:
// rounds 1-2 (F5 at once after the last key, twice), rounds 3-4 (once
// settled, then at once), and F5 while the peer types.

/** The host in its own context, the peer joined, carets both ways. */
async function reloadPair(t, rights) {
    const peer = await t.peer()
    const host = await ownHost(t)
    t._host = host
    t._peer = peer
    const link = await shareNote(host, rights)
    await host.keyboard.press('Escape')
    await joinByToolbar(peer, link)
    await bothCarets(t, host, peer)
    await look(t, 'r0-settled')
    return { host, peer }
}

/** After a host's reload: back, live, every word written still on both
 *  sides, no "changed elsewhere" on the peer. */
async function backAndWhole(t, host, peer, rights, written, tag) {
    await ready(host, { withText: true })
    await t.within(host, async () => /live/.test((await statusOf(host)) ?? ''), 10_000, `${tag}: the host's share back, live`)
    if (rights === 'comment') await t.within(host, async () => (await suggestionBarsOf(host)).length > 0, 6000, `${tag}: the pending suggestion survives as a suggestion on the host`)
    await bothCarets(t, host, peer, 10_000, `${tag}: carets both ways again`)
    for (const w of written) await t.within(host, async () => (await allTextOf(host)).includes(w), 8000, `${tag}: "${w}" on the host`)
    await t.settled([host, peer])
    for (const w of written) t.expect((await allTextOf(peer)).includes(w), `${tag}: "${w}" still on the peer`)
    const banner = await peer.evaluate(() => document.body.innerText.match(/changed elsewhere[^\n]*/)?.[0] ?? null)
    t.expect(!banner, `${tag}: the peer is not told its note "changed elsewhere" (${banner})`)
    await look(t, `${tag}-reloaded`)
}

/** Rounds: the peer types in an item, the host presses F5 at once (the
 *  reload races the peer's change on its way: the flush pause, the host's
 *  sidecar write) or once settled (as a person reloading a while later:
 *  pass 2's 1.5-8 s rounds). */
const caseReload = (rights, part) => ({
    name: `acc3-reload-${part === 1 ? '' : 'again-'}${rights}`,
    // F5 the instant the peer's last key is typed: the peer's own words
    // are lost now and then (gone from the peer too, "changed elsewhere"),
    // in either part. An editor bug for live-fixes (SESSION.md).
    tags: ['accept', 'live-boundary', 'reload'],
    timing: 'real',
    async run(t) {
        const { host, peer } = await reloadPair(t, rights)
        const written = []
        const rounds = part === 1 ? [[1, 0, 'at once'], [2, 1, 'at once']] : [[3, 0, 'settled'], [4, 1, 'at once']]
        for (const [round, item, when] of rounds) {
            t.step(`peer types in item ${item + 1}; host presses F5 ${when} (${round})`)
            const said = sentence(`peer-r${round}`)
            await typeAt(peer, peer.locator('.ezco-mde-body li p').nth(item), said)
            written.push(said.trim())
            await t.shot(peer, `r${round}-typed`)
            if (when === 'settled') await t.settled([host, peer])
            const how = await pressF5(host)
            t.log(`round ${round}: reloaded by ${how}`)
            await backAndWhole(t, host, peer, rights, written, `r${round}`)
        }
    },
})

/** F5 while the peer types; then both type; then the host closes its tab. */
const caseReloadThrough = (rights) => ({
    name: `acc3-reload-through-${rights}`,
    tags: ['accept', 'live-boundary', 'reload'],
    timing: 'real',
    async run(t) {
        const { host, peer } = await reloadPair(t, rights)
        const written = []
        t.step('the peer keeps typing while the host presses F5')
        const long = ` typing through ${rnd()} the reload one key at a time end.`
        await typeAt(peer, peer.locator('.ezco-mde-body li p').nth(2), '')
        const typing = typeKeys(peer, long)
        // Mid-sentence: the host has the first words when it reloads.
        await waitFor(host, async () => (await allTextOf(host)).includes(long.trim().slice(0, 14)), 8000, 'the host to have the first words').catch((e) => t.log(e.message))
        const how = await pressF5(host)
        t.log('typing through: reloaded by', how)
        await typing
        written.push(long.trim())
        await backAndWhole(t, host, peer, rights, written, 'r5-through')
        t.log('typed through: peer item 3 ends', JSON.stringify((await itemText(peer, 2)).slice(-70)), '| host', JSON.stringify((await itemText(host, 2)).slice(-70)))

        t.step('the peer\'s later words reach the host; the host\'s reach the peer')
        const s2 = sentence('peer-later')
        await typeAt(peer, peer.locator('.ezco-mde-body li p').nth(1), s2)
        await t.within(host, async () => (await allTextOf(host)).includes(s2.trim()), 8000, 'the host receives the peer\'s later words')
        await t.within(host, () => caretBy(host, s2.trim()), 5000, 'the host draws the peer\'s caret right after them')
        const hs = sentence('host-later')
        await typeAt(host, host.locator('.ezco-mde-body li p').nth(2), hs)
        await t.within(peer, async () => (await textOf(peer)).includes(hs.trim()), 8000, 'the peer receives the host\'s words')
        await look(t, 'r6-both-typed')

        t.step('host closes its tab (pass 2)')
        await host.close()
        await t.within(peer, async () => (await visibleCarets(peer)).length === 0, 5000, 'host gone: no ghost caret on the peer')
        await t.within(peer, async () => !/synced with 1 peer/.test((await statusOf(peer)) ?? ''), 5000, 'host gone: the peer\'s status does not claim a peer')
        await t.shot(peer, 'r7-host-closed')
    },
})

// ------------------------------------------------------------------------------
// A commenter's caret on the host, sampled; two commenters (pass 3)
// ------------------------------------------------------------------------------

const caseCaret = (p2item, settle = false) => ({
    name: `acc3-caret-commenter-p2-item${p2item + 1}${settle ? '-settled' : ''}`,
    tags: ['accept', 'live-boundary', 'caret'],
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
            await typeKeys(peer, said.slice(i * 6, i * 6 + 6))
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
            // (Was three seconds of the clock: peer 2 idle and in step.)
            await t.settled([host, peer, peer2])
        } else {
            // Its join done (the note live, nothing under way). Typing at
            // the very instant the note shows is `acc3-first-keys-*`'s
            // subject (a second commenter's first keys can land at the
            // note's end there: the editor's, recorded by
            // `acc3-first-keys-second-peer-comment`); here it would only
            // cascade into every caret check after it. Pass 3's runs had
            // the same margin by accident: a screenshot per step.
            await t.within(peer2, async () => (await stateOf(peer2)).live?.ready, 10_000, 'peer 2 live')
            await idle(peer2)
        }
        t.step('peer 2 types, peer 1 in item 3 (both suggestions)')
        const s2 = sentence('peertwo')
        await typeAt(peer2, peer2.locator('.ezco-mde-body li p').nth(p2item), s2)
        await drawn(peer2)
        t.log('peer 2 own: has its words', (await allTextOf(peer2)).includes(s2.trim()), 'caret at', await caretPositionOf(peer2), 'item text', JSON.stringify((await itemText(peer2, p2item)).slice(-90)))
        await t.shot(peer2, 'k3a-peer2-typed')
        t.expect((await allTextOf(peer2)).includes(s2.trim()), 'peer 2 sees the words it typed')
        await t.within(host, async () => (await allTextOf(host)).includes(s2.trim()), 4000, 'the host gets peer 2\'s words')
        const s1 = sentence('peerone')
        await typeAt(peer, peer.locator('.ezco-mde-body li p').nth(2), s1)
        await t.within(peer, () => caretBy(peer, s2.trim()), 5000, 'peer 1 draws peer 2\'s caret after peer 2\'s words')
        await t.within(peer2, () => caretBy(peer2, s1.trim()), 5000, 'peer 2 draws peer 1\'s caret after peer 1\'s words in item 3')
        await t.within(host, () => caretBy(host, s2.trim()), 5000, 'the host draws peer 2\'s caret after its words')
        await t.within(host, () => caretBy(host, s1.trim()), 5000, 'the host draws peer 1\'s caret after its words')
        await look(t, 'k3-two-commenters')
        t.step('each types more')
        const m2 = ` more${rnd()}`
        await typeKeys(peer2, m2)
        const m1 = ` again${rnd()}`
        await typeKeys(peer, m1)
        await t.within(peer, () => caretBy(peer, m2.trim()), 5000, 'peer 1 draws peer 2\'s caret after its newest words')
        await t.within(peer2, () => caretBy(peer2, m1.trim()), 5000, 'peer 2 draws peer 1\'s caret after its newest words')
        await look(t, 'k4-more')
    },
})

// ------------------------------------------------------------------------------
// A second peer: seen at once, the status counts three; each one's words
// where it typed them; its leaving (pass 3, with pass 2's `acc2-f`)
// ------------------------------------------------------------------------------

const caseSecond = (rights) => ({
    name: `acc3-second-peer-${rights}`,
    tags: ['accept', 'live-boundary', 'second'],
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
        const counts = /\b2 peers\b|\b3\b|three|two/
        for (const [side, page] of [['host', host], ['peer', peer], ['peer2', peer2]]) await t.within(page, async () => counts.test((await statusOf(page)) ?? ''), 3000, `${side}: the status counts three people`)
        const l = await look(t, 's1-three')
        t.log('statuses with two:', l0.host.status, '|', l0.peer.status)
        for (const side of ['host', 'peer', 'peer2']) t.log(`${side} status with three: ${l[side].status}; avatars ${JSON.stringify(l[side].avatars)}`)

        t.step('peer 2 types in item 1; peer 1 types in item 3')
        const s2 = sentence('peer2')
        await typeAt(peer2, peer2.locator('.ezco-mde-body li p').first(), s2)
        const s1 = sentence('peer1')
        await typeAt(peer, peer.locator('.ezco-mde-body li p').nth(2), s1)
        for (const [side, page] of [['host', host], ['peer1', peer], ['peer2', peer2]]) await t.within(page, async () => (await allTextOf(page)).includes(s1.trim()) && (await allTextOf(page)).includes(s2.trim()), 8000, `${side} shows both peers' words`)
        await t.within(peer, () => caretBy(peer, s2.trim()), 5000, 'peer 1 draws peer 2\'s caret after its words')
        await t.within(peer2, () => caretBy(peer2, s1.trim()), 5000, 'peer 2 draws peer 1\'s caret after its words')
        // Pass 2: each one's words at the end of the item it typed in.
        for (const [side, page] of [['host', host], ['peer1', peer], ['peer2', peer2]]) {
            const i1 = await itemText(page, 0)
            const i3 = await itemText(page, 2)
            t.log(side, 'item 1:', JSON.stringify(i1.slice(-60)), 'item 3:', JSON.stringify(i3.slice(-80)))
            t.expect(i1.endsWith(s2.trim()), `${side}: peer 2's words at the end of item 1, where it typed them`)
            t.expect(i3.endsWith(s1.trim()), `${side}: peer 1's words at the end of item 3, where it typed them`)
        }
        await look(t, 's2-typed')

        t.step('peer 2 closes its tab')
        await t.leave(t._peer2page)
        t._peer2 = null
        await t.within(peer, async () => (await visibleCarets(peer)).length === 1, 8000, 'peer 1 drops peer 2\'s caret')
        await t.within(host, async () => (await visibleCarets(host)).length === 1, 8000, 'the host drops peer 2\'s caret')
        const l3 = await look(t, 's3-gone')
        t.log('status after peer2 left: host', l3.host.status, 'peer', l3.peer.status)
    },
})

// ------------------------------------------------------------------------------
// The first keys right after a join (no wait for the carets): a person types
// as soon as the note is on screen (pass 3)
// ------------------------------------------------------------------------------

const caseFirstKeys = (rights, second, after = null) => ({
    name: `acc3-first-keys-${second ? 'second-peer' : 'peer'}-${rights}${after ? `-after-${after}` : ''}`,
    tags: ['accept', 'live-boundary', 'first'],
    // Keys typed the instant a joined note opens land at its end now and
    // then: the known "first click after the join" (SESSION.md).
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
        // (Pass 3 waited 500, 1000 and 2000 ms of the clock: the newcomer
        // drawing the others' carets, then everyone settled, instead.)
        if (after === 'carets') await t.within(typer, async () => (await visibleCarets(typer)).length >= 2, 5000, 'the newcomer draws the others')
        if (after === 'settled') await t.settled([host, peer, typer])
        t.step('the newcomer types in item 2 at once')
        const w = sentence('first')
        try {
            await typeAt(typer, typer.locator('.ezco-mde-body li p').nth(1), w)
        } catch (error) {
            // The note's view was replaced under the click (seen right
            // after a join): a person would click again and type.
            t.log('first click failed:', error.message.split('\n')[0], '; again')
            await drawn(typer)
            await typeAt(typer, typer.locator('.ezco-mde-body li p').nth(1), w)
        }
        await drawn(typer)
        await idle(typer)
        t.log('newcomer own: has its words', (await allTextOf(typer)).includes(w.trim()), 'caret at', await caretPositionOf(typer), 'item 2', JSON.stringify((await itemText(typer, 1)).slice(-80)))
        t.log('note view replaced since open:', await typer.evaluate(() => window.__dom0 !== window.editor.view.dom), `(${Date.now() - swapT0} ms)`)
        await look(t, 'f1-typed-at-once')
        t.expect((await allTextOf(typer)).includes(w.trim()), 'the newcomer sees the words it typed at once')
        t.expect((await itemText(typer, 1)).endsWith(w.trim()), 'the words are at the end of item 2, where the newcomer clicked')
        await t.within(host, async () => (await itemText(host, 1)).endsWith(w.trim()), 4000, 'the host shows them at the end of item 2')
        await t.within(host, async () => (await allTextOf(host)).includes(w.trim()), 4000, 'the host gets them')
        if (second) await t.within(peer, async () => (await allTextOf(peer)).includes(w.trim()), 4000, 'peer 1 gets them')
    },
})

export const scenarios = [
    ...['comment', 'edit'].flatMap((r) => [caseA(r), caseAwayPast(r), caseB(r), caseC(r), fenceBefore(r), neighbours(r), settingsSides(r), caseD(r), caseG(r), caseAway(r), caseReload(r, 1), caseReload(r, 2), caseReloadThrough(r), caseSecond(r)]),
    caseCaret(0),
    caseCaret(1),
    caseCaret(1, true),
    ...['comment', 'edit'].flatMap((r) => [caseFirstKeys(r, false), caseFirstKeys(r, true)]),
    caseFirstKeys('edit', true, 'carets'),
    caseFirstKeys('edit', true, 'settled'),
]

// ------------------------------------------------------------------------------
// Final acceptance pass (2026-10-31): two shares of one vault
// ------------------------------------------------------------------------------
//
// No earlier pass shared a second note. The host shares sharing.md with
// peer A, then test.md with peer B, and moves between the two: is the
// channel keyed by the document (each peer sees only its own note, and
// the host only in it) or by the vault (one peer hears the other's note)?

const caseTwoShares = (rights) => ({
    name: `final-two-shares-${rights}`,
    tags: ['accept', 'live-boundary', 'final', '5b'],
    async run(t) {
        const { host, peer, link } = await sharedPair(t, rights)
        t._host = host
        t._peer = peer
        await t.within(peer, () => liveOf(peer), 10_000, 'peer A live')
        await recordEnvelopes(peer)
        const sharingText = squash(await textOf(host))
        const marker = sharingText.split(' ').filter((w) => w.length > 6)[3] ?? sharingText.slice(0, 12)
        const peerNote = squash(await textOf(peer))

        t.step('the host opens test.md (not shared yet)')
        await openFile(host, 'test.md')
        await fileOpen(host, 'test.md')
        await t.within(peer, () => seesAway(peer), 5000, 'peer A sees the host away (before the second share)')
        t.log('peer A people before the second share', JSON.stringify((await stateOf(peer))?.live?.people), 'status', await statusOf(peer))
        t.step('the host shares test.md, Can edit')
        const link2 = await shareNote(host, 'edit')
        await host.keyboard.press('Escape')
        t.expect(link2 && link2 !== link, 'a second link')
        t.log('peer A people after the second share', JSON.stringify((await stateOf(peer))?.live?.people), 'status', await statusOf(peer))
        await t.within(peer, () => seesAway(peer), 5000, 'peer A still sees the host (away) after the second share')
        t.eq(squash(await textOf(peer)), peerNote, 'peer A’s note unchanged once the host is in test.md')

        t.step('peer B joins test.md')
        const peer2 = await t.side('peer2')
        t._peer2 = peer2
        await joinByToolbar(peer2, link2)
        await t.within(peer2, async () => (await textOf(peer2)).includes('Link previews'), 10_000, 'peer B shows test.md')
        await t.within(peer2, () => liveOf(peer2), 10_000, 'peer B live')
        await recordEnvelopes(peer2)
        await look(t, 'two-joined')
        t.expect(!(await textOf(peer2)).includes(marker), 'peer B never shows sharing.md’s words')

        t.step('the host types in test.md; peer B sees it, peer A nothing')
        const hostWords = ` host in test ${rnd()}`
        await typeAt(host, host.locator('.ezco-mde-body p').filter({ hasText: /\S/ }).first(), hostWords)
        await t.within(peer2, async () => (await textOf(peer2)).includes(hostWords.trim()), 5000, 'peer B shows the host’s words')
        await t.within(peer2, async () => (await visibleCarets(peer2)).length === 1, 5000, 'peer B draws the host’s caret')
        await t.settled([host, peer2])
        await idle(peer)
        t.eq(squash(await textOf(peer)), peerNote, 'peer A’s note unchanged')
        t.eq((await visibleCarets(peer)).length, 0, 'no caret on peer A')
        t.expect(!(await envelopesOf(peer)).some((e) => e.body.includes(hostWords.trim())), 'the host’s test.md words in no envelope peer A received')
        t.log('peer A people', JSON.stringify((await stateOf(peer))?.live?.people), 'peer B people', JSON.stringify((await stateOf(peer2))?.live?.people))
        t.expect(((await stateOf(peer))?.live?.people ?? []).length <= 1, 'peer A knows of the host only, not of peer B')

        t.step('peer B types in test.md; the host sees it, peer A nothing')
        const bWords = ` peer B ${rnd()}`
        await typeAt(peer2, peer2.locator('.ezco-mde-body p').filter({ hasText: /\S/ }).last(), bWords)
        await t.within(host, async () => (await textOf(host)).includes(bWords.trim()), 5000, 'the host shows peer B’s words')
        await t.settled([host, peer2])
        await idle(peer)
        t.expect(!(await allTextOf(peer)).includes(bWords.trim()), 'peer B’s words not on peer A')
        t.expect(!(await envelopesOf(peer)).some((e) => e.body.includes(bWords.trim())), 'peer B’s words in no envelope of peer A’s')
        t.eq((await visibleCarets(peer)).length, 0, 'no caret on peer A')
        await look(t, 'b-typed')

        t.step('the host goes back to sharing.md and types there')
        await openFile(host, 'sharing.md')
        await fileOpen(host, 'sharing.md')
        await t.within(peer, async () => !(await seesAway(peer)) && liveOf(peer), 8000, 'peer A sees the host back')
        await t.within(peer, async () => (await visibleCarets(peer)).length === 1, 8000, 'peer A draws the host’s caret again')
        await t.within(host, async () => (await visibleCarets(host)).length === 1, 8000, 'the host draws one caret (peer A’s), not peer B’s')
        await t.within(peer2, () => seesAway(peer2), 5000, 'peer B sees the host away')
        const back = ` host back ${rnd()}`
        await typeAt(host, host.locator('.ezco-mde-body h1').first(), back)
        await t.within(peer, async () => (await textOf(peer)).includes(back.trim()), 5000, 'peer A shows the host’s words')
        await t.settled([host, peer])
        await idle(peer2)
        t.log('host status back', await statusOf(host), 'peer A status', await statusOf(peer))
        // A share per note (m4): back on sharing.md the host is live on its
        // share again, not "away from the live note"; test.md's share is
        // still open, its note left live (peer B sees the host elsewhere).
        const hostBack = await stateOf(host)
        t.expect(hostBack?.live?.on && !/away from the live note/.test(hostBack?.status ?? ''), 'the host live on sharing.md, not away')
        t.eq(hostBack?.share?.all?.length, 2, 'both shares open on the host')
        t.eq((hostBack?.live?.away ?? []).length, 1, 'test.md left live (one away slot)')
        t.expect(!(await textOf(peer2)).includes(back.trim()), 'peer B never shows them')
        t.expect(!(await envelopesOf(peer2)).some((e) => e.body.includes(back.trim()) || e.body.includes(marker)), 'sharing.md in no envelope of peer B’s')
        t.eq((await visibleCarets(peer2)).length, 0, 'no caret on peer B')
        t.expect((await textOf(peer2)).includes(bWords.trim()) && (await textOf(peer2)).includes(hostWords.trim()), 'peer B keeps test.md as it was')
        await look(t, 'host-back')
    },
})
scenarios.push(caseTwoShares('comment'), caseTwoShares('edit'))
