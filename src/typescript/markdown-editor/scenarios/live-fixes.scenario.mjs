// SPDX-License-Identifier: AGPL-3.0-only
// ==============================================================================
// Stream `live-fixes` (mission 3): the editor bugs the fast suite exposed,
// where no earlier scenario does what the person does
// ==============================================================================
//
// The others are verified by the scenarios that found them:
// `acc2-a-5b-edit` (the host back from away past the liveness window),
// `accept-c-live-url-paused` and `accept-c-live-*` (a flush mid-URL),
// `acc3-first-keys-*` (keys the instant a joined note shows),
// `acc3-reload-through-*` (typing through a host's reload) and
// `accept-focus-*` (the two focus flakes).

import { caretsOf, markdownOf, runCommand, idle, sharedPair, waitFor, stateOf } from './lib.mjs'

const RIGHTS_DOWN = { read: 0, comment: 1, edit: 2 }

/** `FAST_LIVE_TIMING`'s heartbeat and liveness window (live.ts). */
const FAST = { heartbeat: 500, liveFor: 2000, forget: 2000 }

/** Until `page`'s live session has beaten `n` more heartbeats than now:
 *  a window waited out by counting, never by the clock. */
async function beats(page, n) {
    const from = (await stateOf(page)).live.beats
    await waitFor(page, async () => (await stateOf(page)).live.beats >= from + n, FAST.heartbeat * (n + 4), `${n} heartbeats`)
}
const pastTheWindow = Math.ceil(Math.max(FAST.liveFor, FAST.forget) / FAST.heartbeat) + 2

export const scenarios = [{
    // A peer whose page hangs (its main thread busy, its socket still
    // open) says nothing more: past the liveness window it is not here.
    // A connection never heard from counted as here for ever (fast-suite
    // critique: under fast timing a hung peer was never dropped).
    name: 'hung-peer-dropped-past-the-window',
    tags: ['live', 'timing'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        await t.within(host, async () => (await stateOf(host)).live?.people.length === 1 && (await caretsOf(host)).length === 1, 10_000, 'the host counts the peer and draws its caret')
        t.step('the peer\'s page hangs')
        // Busy for longer than the scenario waits; the page is closed with
        // its context at the end.
        await peer.evaluate(() => void setTimeout(() => {
            const until = Date.now() + 20_000
            while (Date.now() < until) {
                // (the main thread held, as a page stuck in a long task)
            }
        }))
        t.step('past the liveness window, counted in the host\'s heartbeats')
        await beats(host, pastTheWindow)
        t.eq((await stateOf(host)).live.people, [], 'the host no longer counts the peer as here')
        await t.within(host, async () => (await caretsOf(host)).length === 0, 3000, 'and draws no caret of it')
    },
}, {
    // The second after "Share this note…" (live mode starting, the note's
    // input held): Enter on the title bar's live status was taken for the
    // note, opened nothing, and was typed into the note as a new line once
    // the hold ended.
    name: 'title-bar-key-right-after-sharing',
    tags: ['live', 'chrome'],
    async run(t) {
        const host = await t.host()
        const before = await markdownOf(host)
        t.step('share the note (can edit), close the dialog')
        await runCommand(host, 'Share this note')
        await host.locator('.ezco-mde-share-dialog').waitFor({ timeout: 5000 })
        await waitFor(host, () => host.evaluate(() => !!document.activeElement?.closest('.ezco-mde-share-dialog')), 3000, 'the share dialog to take the focus')
        await host.keyboard.press('Tab')
        for (let i = 0; i < RIGHTS_DOWN.edit; i++) await host.keyboard.press('ArrowDown')
        await host.keyboard.press('Enter')
        // The link made (the dialog shows it): live mode starts now and holds
        // the note's input until it is ready. The keys come as soon as the
        // link is there, as a person quick on the keys does.
        await waitFor(host, () => host.evaluate(() => !!document.querySelector('.ezco-mde-share-link')?.value), 15_000, 'the link')
        await host.keyboard.press('Escape')
        t.step('at once: the title bar\'s field, Tab to the live status, Enter')
        await host.locator('.mac-titlebar .cm-toolbar-input').first().click()
        await host.keyboard.press('Tab')
        // The keys go while the note's input is held (live mode starting):
        // the window the bug was in (logged, so a run outside it is seen).
        t.log('input held as Enter goes', (await stateOf(host)).file.loading, 'live', (await stateOf(host)).live?.on)
        const on = await host.evaluate(() => document.activeElement?.className ?? '')
        t.expect(/ezco-mde-live-status/.test(on), `Tab from the field reaches the live status (on "${on}")`)
        await host.keyboard.press('Enter')
        await t.within(host, () => host.evaluate(() => !!document.querySelector('.ezco-mde-live-pane')), 3000, 'the live status opens its detail')
        await t.shots('detail')
        await host.keyboard.press('Escape')
        await idle(host)
        t.eq(await markdownOf(host), before, 'nothing typed into the note')
        await t.within(host, async () => !!(await stateOf(host)).live?.on, 5000, 'the note live by default once the start is over')
    },
}]
