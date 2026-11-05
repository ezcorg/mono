// SPDX-License-Identifier: AGPL-3.0-only
// ==============================================================================
// Mission 4, stream `load`: the editor under load, on our own pages
// ==============================================================================
//
// Under `--workers 4` (the whole machine loaded) the typing peer's own note
// lost what it typed live: `accept-c-live-callout-fold`, `-embed-in-list`,
// `-task-d2` (SESSION.md, the fast-suite entry). Loading the whole machine
// to reproduce it would perturb every other stream's browsers, so each
// scenario here makes one condition of a loaded machine on its own pages
// and runs the same live-components scenario under it (m4-load.md has
// what each mechanism tried showed):
//
// - `relay300`: the dev server's relay holding everything each page sends
//   for 300 ms (`?relayDelay`, ws-relay.ts's `delay`): a host that answers
//   a join in seconds. The toolbar's join window (2 s under the fast
//   timing) gave up while the share's open went on: the note opened late,
//   not live, and the peer's words reached no one.
// - `livehost6500`: the host's live channel alone answering after 6.5 s
//   (`relayDelayOn=ezco/live/`): a joiner's live start outlasting live
//   mode's hold (6 s, `liveByDefault`). The keys typed after the hold let
//   go fell on a note not editable until the document came: the peer's
//   own Markdown lacked them.
// - `cpu20` (slow: a minute each): Chromium's CPU throttling at 20 times on
//   BOTH pages at once (mission 3 throttled the typing peer only, at 6 and
//   20: nothing). It shows the first loss as the machine made it.
//
// Each wraps the live-components scenario's `t.host`/`t.peer` so the
// condition is on from the page's first load (the join included), as the
// machine's load was, and the scenario's steps and assertions are the
// original's unchanged.

import { scenarios as componentScenarios } from './accept-live-components.scenario.mjs'
import { idle, pasteText, shareNote, sharedPair, stateOf, typeKeys, waitFor } from './lib.mjs'

// ------------------------------------------------------------------------------
// The perturbations
// ------------------------------------------------------------------------------

/** Chromium's CPU throttling at `rate` on `page` (a CDP session of its own). */
async function throttle(page, rate) {
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Emulation.setCPUThrottlingRate', { rate })
}

/** The live-components scenario `name`, with `perturb(t, page, side)` run
 *  on each side as it opens. */
function under(name, suffix, perturb, extra = {}, query = null) {
    const original = componentScenarios.find((s) => s.name === name)
    if (!original) throw new Error(`no scenario ${name}`)
    return {
        ...original,
        ...extra,
        name: `accept-load-${suffix}-${name.replace(/^accept-c-live-/, '')}`,
        tags: ['accept', 'load', `load-${suffix}`],
        async run(t) {
            for (const side of ['host', 'peer']) {
                // A side on its own query (`relayDelay`): opened by
                // `t.side` under the side's name, which `t.host`/`t.peer`
                // then find open.
                const open = query?.[side] ? () => t.side(side, query[side], { withText: side === 'host' }) : t[side]
                t[side] = async () => {
                    const page = await open()
                    // The page's warnings, for the record: a live start
                    // that gave up says why there (`Edit live: …`).
                    page.on('console', (m) => {
                        if (m.type() === 'warning') t.log(`${side} warns: ${m.text().slice(0, 300)}`)
                    })
                    await perturb(t, page, side)
                    return page
                }
            }
            // At each step, for the record: whether each open side is live
            // and ready (a step's keys typed into a note not yet live are
            // read over when the joined document comes in).
            const step = t.step
            const sides = new Map()
            t.step = (name) => {
                step(name)
                for (const [side, page] of sides) void stateOf(page).then((s) => t.log(`  ${side}: live ${s?.live?.on ? (s.live.ready ? 'ready' : 'starting') : 'off'}, busy [${s?.busy?.join(', ')}], ${s?.status}`), () => {})
            }
            for (const side of ['host', 'peer']) {
                const open = t[side]
                t[side] = async () => {
                    const page = await open()
                    sides.set(side, page)
                    return page
                }
            }
            // `LOAD_SAMPLE=1`: every second, each side's state for the record
            // (a debugging aid: a sample is a reading, never a wait).
            const sampler = process.env.LOAD_SAMPLE
                ? setInterval(() => {
                      for (const [side, page] of sides)
                          void page
                              .evaluate(() => {
                                  // The live connections' ages (ms since each was
                                  // connected) and when each was last heard: a
                                  // replaced connection shows as a young one.
                                  const session = window.editor?.storage.liveSession?.session
                                  const now = Date.now()
                                  const ports = session ? [...(session.connected ?? new Map())].map(([port, at]) => `${now - at}/${session.heard?.has(port) ? now - session.heard.get(port) : '-'}`) : []
                                  return { s: window.editor?.storage.testing?.state(), n: window.editor?.getText().length, ports }
                              })
                              .then(({ s, n, ports }) => t.log(`  ~ ${side}: ${s?.file?.path} text ${n}, live ${s?.live?.on ? (s.live.ready ? 'ready' : 'starting') : 'off'}, ports [${ports.join(' ')}], busy [${s?.busy?.join(', ')}], share ${s?.share?.joining ? 'joining' : s?.share?.id ? 'in' : '-'}, ${s?.status}, field ${s?.toolbar?.status}`), () => {})
                  }, 500)
                : null
            try {
                return await original.run(t)
            } finally {
                clearInterval(sampler)
                // For the record: what each side's session said at the end
                // (live, ready, peers, people, changes), so a failure shows
                // whether the two were still connected.
                for (const side of ['host', 'peer']) {
                    const page = await t[side]().catch(() => null)
                    const state = page && !page.isClosed() ? await stateOf(page).catch(() => null) : null
                    const { on, ready, readOnly, changes, pending, people, beats } = state?.live ?? {}
                    t.log(`${side} at the end: ${JSON.stringify({ path: state?.file?.path, live: { on, ready, readOnly, changes, pending, people, beats }, share: state?.share, status: state?.status })}`)
                }
            }
        },
    }
}

// ------------------------------------------------------------------------------
// The matrix
// ------------------------------------------------------------------------------

const LOST = ['accept-c-live-callout-fold', 'accept-c-live-embed-in-list', 'accept-c-live-task-d2']

export const scenarios = []

for (const name of LOST) {
    scenarios.push(under(name, 'relay300', async () => {}, {}, { host: '?ws&relayDelay=300', peer: '?join&ws&relayDelay=300' }))
    scenarios.push(under(name, 'livehost6500', async () => {}, {}, { host: `?ws&relayDelay=6500&relayDelayOn=${encodeURIComponent('ezco/live/')}` }))
}
// Chromium only: Firefox has no CPU throttling (the harness's limit, not
// the editor's; `relay300` is the same condition in both engines). Slow:
// a minute at 20 times.
scenarios.push(under('accept-c-live-task-d2', 'cpu20', async (t, page) => throttle(page, 20), { browsers: ['chromium'], slow: true }))

// The live connection between a host and its joiner stands: under the fast
// timing (a heartbeat each 0.5 s) it was replaced on every heartbeat (the
// link's `ws:<key>` taken for a holder no connection was to, SESSION.md),
// and what was on its way on the old one was dropped. Read from both sides
// over eight heartbeats: the same connection (`since`) throughout.
scenarios.push({
    name: 'accept-load-steady-connection',
    tags: ['accept', 'load'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        const connected = async (page) => {
            const s = await stateOf(page)
            return s?.live?.ready && s.live.connections.length === 1 ? s : null
        }
        t.step('both sides live, one connection each, two heartbeats on')
        // Two heartbeats after both are connected: the pair's start, each
        // side connecting to the other at once, settles on one connection
        // (the lower key's) a moment after the first stands.
        const beatsAt = {}
        for (const [side, page] of [['host', host], ['peer', peer]]) beatsAt[side] = (await waitFor(page, () => connected(page), 15_000, `${side}: live, one connection`)).live.beats
        const first = {}
        for (const [side, page] of [['host', host], ['peer', peer]]) {
            first[side] = await waitFor(page, async () => {
                const s = await connected(page)
                return s && s.live.beats >= beatsAt[side] + 2 ? s : null
            }, 15_000, `${side}: two heartbeats on`)
            t.log(`${side}: ${JSON.stringify(first[side].live.connections)}, ${first[side].live.connects} made, at beat ${first[side].live.beats}`)
        }
        t.step('eight heartbeats later')
        for (const [side, page] of [['host', host], ['peer', peer]]) {
            const later = await waitFor(page, async () => {
                const s = await stateOf(page)
                return s?.live && s.live.beats >= first[side].live.beats + 8 ? s : null
            }, 15_000, `${side}: eight heartbeats`)
            t.log(`${side}: ${JSON.stringify(later.live.connections)}, ${later.live.connects} made, at beat ${later.live.beats}`)
            t.eq(later.live.connections, first[side].live.connections, `${side}: the same live connection after eight heartbeats`)
            // And none made and closed meanwhile (a connection opened each
            // heartbeat that the other side refuses leaves the standing one,
            // but is the same bug; whether the old or the new one goes
            // depends on which key is lower).
            t.eq(later.live.connects, first[side].live.connects, `${side}: no live connection made in eight heartbeats`)
        }
    },
})

// ------------------------------------------------------------------------------
// Critic cases
// ------------------------------------------------------------------------------

// Critic: the field said "Not opened" and the person moved on, typing a
// search in it. The host's late answer then runs the join's `opened()`
// (toolbar.ts): `core.setFilePath` replaces what they typed with the note's
// name and the focus is taken into the note. The join window's own rule
// (the rejection path) is that a reader who has moved on is not
// interrupted: "Not opened" is said only while the field still holds the
// link; the late path has no such check.
scenarios.push({
    name: 'accept-load-critic-late-answer-keeps-field',
    tags: ['accept', 'load', 'critic'],
    async run(t) {
        const host = await t.side('host', '?ws&relayDelay=1500', { withText: true })
        const peer = await t.peer()
        t.step('host shares; peer joins by the field; the window passes')
        const link = await shareNote(host, 'edit')
        await host.keyboard.press('Escape')
        const field = peer.locator('.mac-titlebar .cm-toolbar-input').first()
        await field.click()
        await pasteText(peer, link)
        await waitFor(peer, () => peer.evaluate(() => [...document.querySelectorAll('.cm-search-results .cm-search-result.selected, .cm-search-results [aria-selected="true"]')].some((row) => /Open share link/.test(row.textContent ?? ''))), 5000, 'the prompt')
        await peer.keyboard.press('Enter')
        await waitFor(peer, async () => (/Not opened/.test((await stateOf(peer))?.toolbar?.status ?? '') ? true : null), 30_000, 'the field to say Not opened')
        t.step('the person moves on: a search typed in the field')
        await field.click()
        await peer.keyboard.press('Control+KeyA')
        await peer.keyboard.press('Backspace')
        await typeKeys(peer, 'plan')
        t.step('the late answer opens the note')
        await waitFor(peer, async () => {
            const s = await stateOf(peer)
            return s && s.share?.id && !s.busy.includes('joining') ? true : null
        }, 30_000, 'the join to be over')
        await idle(peer, 30_000)
        const after = await peer.evaluate(() => ({ value: document.querySelector('.mac-titlebar .cm-toolbar-input')?.value ?? null, inField: !!document.activeElement?.classList.contains('cm-toolbar-input') }))
        t.log(`after the late answer: ${JSON.stringify(after)} live ${(await stateOf(peer))?.live?.on}`)
        t.eq(after.value, 'plan', 'the field still holds what the person typed')
        t.expect(after.inField, 'the focus stays in the field')
    },
})

// A joiner's keys held past live mode's 6 s for a document still coming
// are said in its live status ("waiting for the note from …"), not left
// under "synced … live" in silence, and gone once it is in.
scenarios.push({
    name: 'accept-load-livehost-wait-said',
    tags: ['accept', 'load'],
    async run(t) {
        await t.side('host', `?ws&relayDelay=9000&relayDelayOn=${encodeURIComponent('ezco/live/')}`, { withText: true })
        const { peer } = await sharedPair(t, 'edit')
        t.step('the peer waits for the host’s live document')
        const said = await t.within(peer, async () => (/waiting for the note from /.test((await stateOf(peer))?.status ?? '') ? (await stateOf(peer)).status : null), 15_000, 'the peer’s status says it waits for the note')
        t.log(`status: ${said}`)
        await t.shots('waiting')
        t.step('the document in')
        await t.within(peer, async () => ((await stateOf(peer))?.live?.ready ? true : null), 20_000, 'the peer’s session ready')
        await t.within(peer, async () => !/waiting for the note/.test((await stateOf(peer))?.status ?? ''), 3000, 'the wait no longer said')
    },
})
