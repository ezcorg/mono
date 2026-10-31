// ==============================================================================
// The live timing windows, proved fast and (once each, `slow`) in real time
// ==============================================================================
//
// Operator message m8: "Timing windows are knobs, not waits." Every other
// scenario runs the demo with `?timing=fast` (`FAST_LIVE_TIMING` in
// live/live.ts: a 500 ms heartbeat, a 2 s liveness window, presence said
// again every 500 ms and forgotten after 2 s; the toolbar's join given up
// after 2 s, App.tsx). What each window does is proved here with those
// values, and once with the editor's own (`timing: 'real'`, `slow`: out of
// the default gate, `pnpm scenarios --slow`).
//
// No scenario waits out a window by the clock: it counts heartbeats
// (`live.beats`, the test surface) past the window, or waits for the state
// the window's end brings (a person dropped, a caret gone, the field's
// "Not opened").
//
// - The flush pause (the demo's 400 ms either way): typing reaches the
//   other side. Short, so not slow.
// - Kept: two idle people stay "here" on each other's side, carets drawn,
//   past the liveness and presence windows (the heartbeat keeps them heard).
// - Kept: a peer away in another file past the window stays counted, away.
// - Expiry: a peer whose page hangs (its socket open, nothing said) is no
//   longer counted after the liveness window, and its caret goes after
//   presence's `forget`.
// - Expiry: a link whose host does not answer (its page hung, its socket
//   open) is given up after the join's window ("Not opened").
//
// `open`: a scenario that fails on an editor bug recorded for the stream
// that fixes it; the runner lists it apart and it does not fail the gate
// (run.mjs). The two counting ones are open on the same bug: `people()`
// counts a connection never heard from (`seen: null`) as here for ever.

import { caretsOf, fileOpen, openFile, pasteText, sentence, sharedPair, shareNote, stateOf, textOf, typeAt, waitFor } from './lib.mjs'

/** The windows each timing runs with (live.ts's defaults, the demo's
 *  pause; `FAST_LIVE_TIMING`; the toolbar's join window). */
const WINDOWS = {
    real: { heartbeat: 10_000, liveFor: 30_000, forget: 30_000, join: 20_000 },
    fast: { heartbeat: 500, liveFor: 2000, forget: 2000, join: 2000 },
}

const PEOPLE_BUG = 'editor: people() counts a connection never heard from (seen: null) as here for ever (live-fixes)'

/** Until `page`'s session has beaten `n` more heartbeats than now. */
async function beats(page, timing, n) {
    const from = (await stateOf(page)).live.beats
    await waitFor(page, async () => (await stateOf(page)).live.beats >= from + n, WINDOWS[timing].heartbeat * (n + 4), `${n} heartbeats`)
}

/** Heartbeats past the longest of the liveness and forgetting windows. */
const pastTheWindows = (timing) => Math.ceil(Math.max(WINDOWS[timing].liveFor, WINDOWS[timing].forget) / WINDOWS[timing].heartbeat) + 2

/** The scenario fast (in the gate) and with the real windows (slow). */
const both = (make) => {
    const real = make('real')
    return [make('fast'), { ...real, slow: true, tags: [...real.tags, 'slow'] }]
}

const flush = (timing) => ({
    name: `timing-${timing}-flush`,
    tags: ['live', 'timing'],
    timing,
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        await t.within(peer, async () => (await stateOf(peer)).live?.ready, 10_000, 'the peer live')
        t.step('the peer types a sentence')
        const said = sentence('Peer')
        await typeAt(peer, peer.locator('.ezco-mde-body p').filter({ hasText: /\S/ }).last(), said)
        await t.within(host, async () => (await textOf(host)).includes(said.trim()), 10_000, 'the host to show it after the pause')
        await t.settled([host, peer])
        await t.shots('typed')
    },
})

const idleStays = (timing) => ({
    name: `timing-${timing}-idle-peers-stay`,
    tags: ['live', 'timing'],
    timing,
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        await t.within(host, async () => (await caretsOf(host)).some((c) => c.visible) && (await caretsOf(peer)).some((c) => c.visible), 10_000, 'both carets drawn')
        t.step('nobody touches anything, past the liveness window')
        await beats(host, timing, pastTheWindows(timing))
        for (const [side, page] of [['host', host], ['peer', peer]]) {
            const s = await stateOf(page)
            t.eq(s.live.people.length, 1, `${side}: the other one still counted here`)
            t.expect((await caretsOf(page)).some((c) => c.visible), `${side}: the other one's caret still drawn`)
        }
        await t.shots('still-here')
    },
})

const awayStays = (timing) => ({
    name: `timing-${timing}-away-stays-counted`,
    tags: ['live', 'timing'],
    timing,
    open: PEOPLE_BUG,
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        await t.within(peer, async () => (await stateOf(peer)).live?.people.length === 1, 10_000, 'the peer counts the host')
        t.step('the host opens another note')
        await openFile(host, 'test.md')
        await fileOpen(host, 'test.md')
        await t.within(peer, async () => (await stateOf(peer)).live.people.some((p) => p.away), 5000, 'the peer sees the host away')
        await t.within(peer, async () => !(await caretsOf(peer)).length, 5000, 'the host’s caret gone from the peer')
        t.step('past the liveness window')
        await beats(peer, timing, pastTheWindows(timing))
        const people = (await stateOf(peer)).live.people
        t.eq(people.map((p) => p.away), [true], 'the host still counted on the peer, away (not dropped as gone)')
        t.eq((await caretsOf(peer)).length, 0, 'and no caret of it drawn')
        await t.shots('away')
    },
})

const hungDropped = (timing) => ({
    name: `timing-${timing}-hung-peer-dropped`,
    tags: ['live', 'timing', 'liveness'],
    timing,
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        await t.within(host, async () => (await stateOf(host)).live?.people.length === 1 && (await caretsOf(host)).some((c) => c.visible), 10_000, 'the host counts the peer, its caret drawn')
        t.step('the peer’s page hangs: its socket open, nothing said')
        // A laptop asleep, a tab frozen: the page's main thread busy for
        // longer than both windows, so neither its heartbeat nor its
        // presence goes out (its socket stays open: no `bye`).
        const { liveFor, forget, heartbeat } = WINDOWS[timing]
        const hang = Math.max(liveFor, forget) + 6 * heartbeat + 4000
        void peer.evaluate((ms) => { const end = Date.now() + ms; while (Date.now() < end) {} }, hang).catch(() => {})
        await t.within(host, async () => (await stateOf(host)).live.people.length === 0, liveFor + 6 * heartbeat, 'the host no longer counts the silent peer (the liveness window)')
        await t.within(host, async () => !(await caretsOf(host)).length, forget + 6 * heartbeat, 'its caret gone from the host (presence’s forget)')
        t.log('host after:', JSON.stringify((await stateOf(host)).live.people), (await stateOf(host)).status)
        await t.shots('dropped')
    },
})

const joinGivenUp = (timing) => ({
    name: `timing-${timing}-join-given-up`,
    tags: ['live', 'timing', 'join'],
    timing,
    async run(t) {
        const host = await t.host()
        const peer = await t.peer()
        t.step('the host shares, then its page hangs')
        const link = await shareNote(host, 'edit')
        await host.keyboard.press('Escape')
        // Its socket open (the relay takes the peer's connection to it),
        // nothing answered: the join waits out its window. (A host gone
        // altogether is refused by the relay at once, which proves no
        // window.)
        void host.evaluate((ms) => { const end = Date.now() + ms; while (Date.now() < end) {} }, WINDOWS[timing].join + 15_000).catch(() => {})
        t.step('the peer pastes the link: nobody answers')
        await peer.locator('.mac-titlebar .cm-toolbar-input').first().click()
        await pasteText(peer, link)
        await waitFor(peer, () => peer.evaluate(() => [...document.querySelectorAll('.cm-search-results [aria-selected="true"], .cm-search-results .selected')].some((row) => /Open share link/.test(row.textContent ?? ''))), 5000, 'the "Open share link" prompt')
        await peer.keyboard.press('Enter')
        await t.within(peer, async () => /Joining/.test((await stateOf(peer)).toolbar?.status ?? ''), 3000, '“Joining…” in the field')
        const t0 = Date.now()
        await t.within(peer, async () => /^Not opened/.test((await stateOf(peer)).toolbar?.status ?? ''), WINDOWS[timing].join + 5000, 'the join given up after its window: “Not opened…”')
        t.expect(Date.now() - t0 >= WINDOWS[timing].join - 1000, `given up after the window, not before (${Date.now() - t0} ms)`)
        t.log('the field says:', (await stateOf(peer)).toolbar?.status)
        await t.shots('given-up')
    },
})

export const scenarios = [flush('fast'), flush('real'), ...both(idleStays), ...both(awayStays), ...both(hungDropped), ...both(joinGivenUp)]
