// SPDX-License-Identifier: AGPL-3.0-only
// ==============================================================================
// Mission 5's final acceptance pass (2026-11-07): the maintainer's items of
// every stream, on the final tip, one case each (`final-m5-*`)
// ==============================================================================
//
// Written without reading the editor's code. The budget (two hours for
// some forty items) does not allow a fresh case per item, so this file is
// in two parts:
//
// 1. The items taken again: for each item, the case that the stream's own
//    acceptance pass (a fresh tester, who had not seen the code) wrote for
//    the item itself, run again on the tip under a `final-m5-` name, its
//    `open` marker taken off, so that a case that was open passes or fails
//    honestly here. Each row names the case it takes.
// 2. Cases of this pass's own, where the tip changed what was open: a
//    doodle made while live, drawn on by the joiner once live stops (open
//    until share coverage was evaluated when asked); a note in two shares
//    with `live.bridge` off (the default: live with one, and saying so) and
//    on (live with both).
//
// The record: docs/agent-2026-10-26/m5-acceptance.md, "The final pass".

import { frames, ready, typeKeys, idle, joinByToolbar, markdownOf, runCommand, sentence, slash, stateOf, statusOf, textOf, typeAt, waitFor, clickOn, shareNote } from './lib.mjs'
import { scenarios as suggest } from './accept-suggest.scenario.mjs'
import { scenarios as comments3 } from './accept-comments-3.scenario.mjs'
import { scenarios as tabs2 } from './accept-tabs-2.scenario.mjs'
import { scenarios as chrome2 } from './accept-chrome-2.scenario.mjs'
import { scenarios as history } from './accept-history.scenario.mjs'
import { scenarios as shareCoverage } from './accept-share-coverage.scenario.mjs'
import { scenarios as doodle2 } from './accept-doodle-2.scenario.mjs'

export const scenarios = []

// ==============================================================================
// Part 1: each item's case, taken again on the tip
// ==============================================================================

const STREAMS = { suggest, 'comments-3': comments3, 'tabs-2': tabs2, 'chrome-2': chrome2, history, 'share-coverage': shareCoverage, 'doodle-2': doodle2 }

// [stream, the item (short), the stream's case]. The stream acceptance
// passes' own cases where they exist (`accept-…`, `…-acc-…`), the builder's
// item case otherwise.
const ITEMS = [
    ['suggest', '1-leave-return', 'accept-suggest-1-vault-return-two-browsers'],
    ['suggest', '1-withdraw', 'accept-suggest-1-withdraw-in-the-vault'],
    ['suggest', '1-by-hand', 'accept-suggest-1n-by-hand-without-leaving'],
    ['suggest', '2-embed-live', 'accept-suggest-2-embed-backticks-tildes-two-browsers'],
    ['suggest', '3-controls', 'accept-suggest-3-two-runs-two-controls'],
    ['suggest', '4-colours', 'accept-suggest-4-colours-light-dark'],
    ['suggest', '5-presence-over-code', 'accept-suggest-5-tag-over-window-two-browsers'],
    ['comments-3', '1-range-hover', 'comments-3-acc-1-hover-strong'],
    ['comments-3', '2-reply-placeholder', 'comments-3-acc-2-two-people'],
    ['comments-3', '3-active-card', 'comments-3-acc-3-active-card'],
    ['comments-3', '4-5-7f-menus', 'comments-3-acc-4-menus'],
    ['comments-3', '6-spotlight', 'comments-3-acc-6-spotlight'],
    ['comments-3', '7a-quote', 'comments-3-acc-7a-quote'],
    ['comments-3', '7b-replies', 'comments-3-acc-7b-replies'],
    ['comments-3', '7c-reply-field', 'comments-3-acc-7c-field-panel'],
    ['comments-3', '7d-times', 'comments-3-acc-7d-times'],
    ['comments-3', '7e-react', 'comments-3-acc-7e-react'],
    ['tabs-2', '1-no-save-dot', 'tabs-2-accept-no-save-dot'],
    ['tabs-2', '2-strip', 'tabs-2-accept-strip-as-a-code-window'],
    ['tabs-2', '2-hold-still', 'tabs-2-accept-tabs-hold-still-as-shown'],
    ['tabs-2', '2-new-at-end', 'tabs-2-accept-new-tabs-at-the-end'],
    ['tabs-2', '3-no-flash', 'tabs-2-accept-no-flash-of-the-last-title'],
    ['tabs-2', '4-kept', 'tabs-2-accept-a-tab-is-kept'],
    ['tabs-2', '5-dirty-kept', 'tabs-2-accept-dirty-kept'],
    ['tabs-2', '6-code-dot', 'tabs-2-accept-code-window-dot'],
    ['tabs-2', '7-title-bar', 'tabs-2-accept-title-bar'],
    ['tabs-2', '8-answer-2', 'tabs-2-accept-answer-2'],
    // Item 1 is this pass's own case (Part 2): the stream's two cases
    // press the save dot, which tabs-2 removed.
    ['chrome-2', '2-settings-row-second', 'chrome-2-accept-settings-open-while-choosing'],
    ['chrome-2', '3-delete-keeps-name', 'chrome-2-accept-delete-in-codeblock'],
    ['chrome-2', '4-layout-shift', 'chrome-2-accept-layout-tabs-1600'],
    ['chrome-2', '5-list-fence-gap', 'chrome-2-accept-list-fence-typed'],
    ['chrome-2', '6-front-matter', 'chrome-2-accept-front-matter-block-action'],
    ['chrome-2', '7-code-host-width', 'chrome-2-accept-code-host-width'],
    ['chrome-2', 'a3-replacements', 'chrome-2-accept-replacements-blocks'],
    ['chrome-2', '9-quote-wrap-undo', 'chrome-2-accept-wrap-by-mouse'],
    ['history', 'a-panel', 'history-accept-a-plain-bursts'],
    ['history', 'b-entry-shown', 'history-accept-b-list-shown-and-undone'],
    ['history', 'c-revert', 'history-accept-c-live-revert-and-take-back'],
    ['history', 'd-undo-touched', 'history-accept-d-live-undo-touched'],
    ['share-coverage', '1a-attach-after', 'sc-accept-1-owner-adds-picture-doodle-embed-edit'],
    ['share-coverage', '1b-react-resolve', 'sc-accept-2-comment-react-resolve-both-sides'],
    ['share-coverage', '1b-unreact-reopen', 'sc-accept-2n-unreact-and-reopen-cross'],
    ['share-coverage', '1c-contributor-secret', 'sc-accept-3-contributor-types-secret-fence-and-embed'],
    ['share-coverage', '1c-owner-copies-peer-embed', 'sc-accept-3n-owner-copies-peer-embed'],
    ['share-coverage', '1c-owner-undo-peer-embed', 'share-coverage-critic-owner-undo-of-peer-embed'],
    ['share-coverage', '1d-owner-offline', 'sc-accept-4-owner-offline-two-holders'],
    ['share-coverage', 'a2-bridge-on-in-turn', 'share-coverage-two-shares-live-both'],
    ['share-coverage', 'a2-bridge-on-at-once', 'sc-accept-5-two-shares-three-type-at-once'],
    ['share-coverage', 'a2-bridge-on-commenter-b', 'share-coverage-two-shares-commenter-on-b'],
    ['doodle-2', '1-colour', 'doodle-2-accept-colour-live'],
    ['doodle-2', '2-own-tip', 'doodle-2-accept-own-tip-elsewhere'],
    ['doodle-2', '2-pressure', 'doodle-2-pen-pressure'],
    ['doodle-2', '3-off-line-union', 'doodle-2-off-line-union'],
    // A neighbour each where the stream's pass saw one fail (one per stream).
    ['comments-3', 'n-1-nested-hover', 'comments-3-acc-1n-nested'],
    ['history', 'n-d-undo-a-deletion', 'history-accept-d-undo-a-deletion'],
]

const KNOWN_OPEN = {
    'share-coverage-1d-owner-offline': 'a newcomer cannot join while the owner is offline: a link names only the owner (the design, m5-share-coverage.md)',
    'share-coverage-a2-bridge-on-at-once': 'live.bridge (off by default) misplaces words typed at once across the bridge (m5-share-coverage.md, open)',
}
for (const [stream, item, from] of ITEMS) {
    const found = STREAMS[stream].find((s) => s.name === from)
    if (!found) throw new Error(`no case ${from} in accept-${stream}`)
    // The `open` marker off: the item passes or fails here on its own.
    const { open: _open, ...rest } = found
    // Kept open after the pass: the two the review document records as
    // known (a newcomer while the owner is offline is the design; the
    // bridge, off by default, misplaces words typed at once).
    const stillOpen = KNOWN_OPEN[`${stream}-${item}`]
    scenarios.push({ ...rest, ...(stillOpen ? { open: stillOpen } : {}), name: `final-m5-${stream}-${item}`, tags: ['final-m5', `final-m5-${stream}`, ...(found.tags ?? [])] })
}

// ==============================================================================
// Part 2: this pass's own cases
// ==============================================================================

const doodlesOf = async (page) => (await stateOf(page))?.doodles ?? []
const firstDoodle = async (page) => (await doodlesOf(page))[0] ?? null
const lastParagraph = (page) => page.locator('.ezco-mde-body p').filter({ hasText: /\S/ }).last()

/** A stroke across the first doodle's sheet, at height `fy` (a fraction). */
async function stroke(page, fy, [fx0, fx1] = [0.1, 0.5]) {
    const sheet = page.locator('.ezco-mde-doodle-sheet').first()
    await sheet.scrollIntoViewIfNeeded()
    const box = await sheet.boundingBox()
    await page.mouse.move(box.x + fx0 * box.width, box.y + fy * box.height)
    await page.mouse.down()
    await page.mouse.move(box.x + fx1 * box.width, box.y + (fy + 0.1) * box.height, { steps: 10 })
    await page.mouse.up()
}

async function liveOn(t, page) {
    await t.within(page, async () => (await stateOf(page))?.live?.on && (await stateOf(page))?.live?.ready, 20_000, 'the page live, its document in')
}

// ------------------------------------------------------------------------------
// doodle-2, the answer-2 merge, its open case: a doodle made while a note
// is live, and both sides drawing on it once live stops. The stream's case
// drew while the two were apart; here they stay connected, as two people
// who just turned live off, and each stroke should reach the other with no
// "only shown here" refusal and no conflict copy.
// ------------------------------------------------------------------------------

// The neighbour (`-peer-first`): the same, but the peer draws first once
// live stops; the host's first stroke after that was lost on the host
// itself in every run (both engines).
for (const hostFirst of [true, false]) scenarios.push({
    name: hostFirst ? 'final-m5-doodle-2-made-live-drawn-after' : 'final-m5-doodle-2-n-made-live-peer-first',
    tags: ['final-m5', 'final-m5-doodle-2', 'share', 'doodle'],
    timeout: 150_000,
    async run(t) {
        const before = hostFirst ? 1 : 0
        const host = await t.host()
        const peer = await t.peer()
        t.step('the host shares the note to edit, the peer joins: live')
        const link = await shareNote(host, 'edit')
        await host.keyboard.press('Escape')
        await joinByToolbar(peer, link)
        await liveOn(t, host)
        await liveOn(t, peer)

        t.step('while live, the host makes a doodle and draws a stroke')
        await typeAt(host, lastParagraph(host), '')
        await host.keyboard.press('Enter')
        await slash(host, 'doodle', { label: 'Doodle' })
        await t.within(host, async () => (await doodlesOf(host)).length === 1, 10_000, 'the host’s doodle')
        await idle(host)
        await stroke(host, 0.15)
        await t.within(peer, async () => (await firstDoodle(peer))?.strokes.length === 1, 15_000, 'the peer shows the stroke')
        await t.settled([host, peer])
        await t.shots('made-live')

        t.step('both stop editing live')
        await runCommand(peer, 'Stop editing live')
        await runCommand(host, 'Stop editing live')
        await t.within(peer, async () => !(await stateOf(peer))?.live?.on, 8000, 'the peer not live')
        await t.within(host, async () => !(await stateOf(host))?.live?.on, 8000, 'the host not live')
        await idle(host)
        await idle(peer)

        if (hostFirst) {
            t.step('the host draws first, not live')
            await stroke(host, 0.35, [0.05, 0.3])
            await idle(host)
            await t.within(peer, async () => (await firstDoodle(peer))?.strokes.length === 2, 20_000, 'the host’s not-live stroke on the peer')
        }
        t.step('the peer draws: not refused, and the host gets it')
        await stroke(peer, 0.2, [0.6, 0.9])
        await idle(peer)
        const peerDoodle = await firstDoodle(peer)
        t.log(`peer doodle: ${JSON.stringify(peerDoodle)}`)
        t.eq(peerDoodle?.refused ?? null, null, 'the peer may draw on it')
        t.eq(peerDoodle?.strokes.length, 2 + before, 'the peer’s stroke drawn on the peer')
        await t.within(host, async () => (await firstDoodle(host))?.strokes.length === 2 + before, 20_000, 'the peer’s stroke on the host')

        t.step('the host draws: the peer gets it')
        // (High on the sheet: its lower part can be below the window.)
        t.log(`host doodle before: ${JSON.stringify(await firstDoodle(host))}`)
        await stroke(host, 0.3, [0.05, 0.3])
        await idle(host)
        t.log(`host doodle after: ${JSON.stringify(await firstDoodle(host))}`)
        t.eq((await firstDoodle(host))?.strokes.length, 3 + before, 'the host’s own stroke drawn on the host')
        await t.shot(host, 'host-drew')
        await t.within(peer, async () => (await firstDoodle(peer))?.strokes.length === 3 + before, 20_000, 'the host’s next stroke on the peer')
        await idle(host)
        t.log(`host strokes ${JSON.stringify((await firstDoodle(host))?.strokes)}, peer strokes ${JSON.stringify((await firstDoodle(peer))?.strokes)}`)
        t.log(`statuses: host ${await statusOf(host)} / peer ${await statusOf(peer)}`)
        // A control: the host's words, not live, after the same stop.
        const words = sentence('Host')
        await typeAt(host, host.locator('.ezco-mde-body p').filter({ hasText: /\S/ }).first(), words)
        await idle(host)
        const wordsArrived = await waitFor(peer, async () => (await textOf(peer)).includes(words.trim()), 15_000, 'the host’s words').then(() => true, () => false)
        t.log(`control: the host's words reached the peer not live: ${wordsArrived}`)
        await idle(peer)
        // (Waited for: the peer's doodle is read again when the note's text arrives.)
        await t.within(peer, async () => JSON.stringify((await firstDoodle(peer))?.strokes) === JSON.stringify((await firstDoodle(host))?.strokes), 10_000, 'the same strokes on both')
        const banner = await peer.evaluate(() => /only shown here/i.test(document.querySelector('.ezco-mde-body')?.textContent ?? ''))
        t.expect(!banner, 'no "only shown here" on the peer')
        const copies = await host.evaluate(() => (window.editor.storage.persistence.options.fs.readDir('').catch(() => [])).then((l) => l.map(([n]) => n).filter((n) => /conflict|\d{4}-\d\d-\d\d \d\d\.\d\d/.test(n))))
        t.eq(copies, [], 'no conflict copy on the host')
        await t.shots('drawn-after')
    },
})

// ------------------------------------------------------------------------------
// Answer 2's leftover: a note covered by two shares. `live.bridge` is off
// by default, so the expectation on the tip is "live with one", with the
// status saying so, on the sharer's side and on the holder left out.
// (With the setting on: Part 1's `final-m5-share-coverage-a2-bridge-on-*`.)
// ------------------------------------------------------------------------------

/** "Share this note…" with `scope` (`note`, `linked`), `rights`: the link. */
async function shareScoped(page, scope, rights) {
    await runCommand(page, 'Share this note')
    await page.locator('.ezco-mde-share-dialog').waitFor({ timeout: 5000 })
    await waitFor(page, () => page.evaluate(() => !!document.activeElement?.closest('.ezco-mde-share-dialog')), 3000, 'the share dialog focused')
    if (scope === 'linked') await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Tab')
    for (let i = 0; i < { read: 0, comment: 1, edit: 2 }[rights]; i++) await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    const link = await waitFor(page, () => page.evaluate(() => {
        const field = document.querySelector('.ezco-mde-share-link')
        if (!field || document.activeElement !== field) return null
        return field.value.slice(field.selectionStart ?? 0, field.selectionEnd ?? 0) || null
    }), 15_000, 'the share link')
    await page.keyboard.press('Escape')
    await idle(page)
    return link
}

scenarios.push({
    name: 'final-m5-share-coverage-a2-bridge-off-live-with-one',
    tags: ['final-m5', 'final-m5-share-coverage', 'share', 'live'],
    timeout: 150_000,
    async run(t) {
        const host = await t.host()
        const a = await t.peer()
        const b = await t.side('b')
        // \`live.bridge\` left as it ships (off): no setting touched.
        t.step('the host shares the note twice (the note; with what it links to), each to edit; one holder each joins')
        const linkA = await shareScoped(host, 'note', 'edit')
        const linkB = await shareScoped(host, 'linked', 'edit')
        await joinByToolbar(a, linkA)
        await joinByToolbar(b, linkB)
        // Not \`idle\`: a holder of the share the session is not on stays
        // "loading" (logged below); the note it shows is what is read.
        await waitFor(a, async () => (await textOf(a)).includes('Sharing a note'), 20_000, 'A’s note shown')
        await waitFor(b, async () => (await textOf(b)).includes('Sharing a note'), 20_000, 'B’s note shown')
        for (const [side, page] of [['a', a], ['b', b]]) t.log(`${side}: busy ${JSON.stringify((await stateOf(page))?.busy)}, live ${JSON.stringify({ on: (await stateOf(page))?.live?.on, ready: (await stateOf(page))?.live?.ready })}`)
        t.eq((await stateOf(host))?.live?.bridges ?? [], [], 'no bridge on the host')
        const statuses = { host: await statusOf(host), a: await statusOf(a), b: await statusOf(b) }
        t.log(`statuses: ${JSON.stringify(statuses)}`)

        t.step('the host types: one holder gets it live, the other not')
        const words = sentence('Host')
        await typeAt(host, lastParagraph(host), words)
        await t.within(host, async () => (await textOf(a)).includes(words.trim()) || (await textOf(b)).includes(words.trim()), 20_000, 'the host’s words on one holder')
        await idle(host)
        const onA = (await textOf(a)).includes(words.trim())
        const onB = (await textOf(b)).includes(words.trim())
        t.log(`host's words: on A ${onA}, on B ${onB}`)
        t.expect(onA !== onB, 'live with exactly one of the two shares')
        const left = onA ? b : a
        t.step('the host’s status detail says it is live with one link only')
        await clickOn(host, host.locator('.ezco-mde-live-status').first())
        await t.within(host, () => host.evaluate(() => [...document.querySelectorAll('.ezco-mde-live-pane-other, .ezco-mde-live-pane')].some((x) => /link only|not live with you/.test(x.textContent ?? ''))), 5000, 'the host’s detail says live with one link')
        await t.shots('host-detail')
        await host.keyboard.press('Escape')
        t.step('the holder left out: its status does not claim live with the host')
        const leftStatus = await statusOf(left)
        t.log(`left-out holder's status: ${leftStatus}`)
        t.expect(!/^\s*live\b(?!.*(away|not|only|waiting))/i.test(leftStatus ?? '') || !(await stateOf(left))?.live?.on, `the left-out holder does not say plain "live" (${leftStatus})`)
        // The fix (m5-share-coverage.md, "Final-pass fix"): the sharer's
        // replica answers the join (`live.bridge` off), and the holder goes
        // not live, saying why, in plain words.
        await t.within(left, async () => (await stateOf(left))?.live?.notLive === 'other-link' && !(await stateOf(left))?.live?.on, 20_000, 'the left-out holder is not live, the sharer live by another link')
        t.expect(/not live: the sharer is live on this note by another link/.test((await statusOf(left)) ?? ''), `the left-out holder's status says so (${await statusOf(left)})`)
        t.step('the left-out holder types: its words are not lost')
        const mine = sentence('Left')
        await typeAt(left, lastParagraph(left), mine)
        await t.within(left, async () => (await markdownOf(left)).includes(mine.trim()), 20_000, 'the left-out holder keeps its own words')
        t.log(`left-out live: ${JSON.stringify({ on: (await stateOf(left))?.live?.on, ready: (await stateOf(left))?.live?.ready })}, its text has the words: ${(await textOf(left)).includes(mine.trim())}`)
        await clickOn(left, left.locator('.ezco-mde-live-status').first()).catch(() => t.log('no live status to open on the left-out holder'))
        t.log(`left-out detail: ${await left.evaluate(() => document.querySelector('.ezco-mde-live-pane')?.textContent ?? '(none)')}`)
        await t.shot(left, 'left-out-detail')
        t.log(`left-out after typing: ${JSON.stringify((await stateOf(left))?.busy)} save ${JSON.stringify((await stateOf(left))?.save)}`)
        t.step('the left-out holder’s words are saved, as when the sharer is away')
        await t.within(left, async () => (await stateOf(left))?.save?.state === 'saved', 20_000, 'the left-out holder’s note saved')
        // An ordinary write: when the host's live save of the note reached
        // this holder's store first (Firefox, mostly), its save is refused
        // and its words go to a conflict copy beside the note (with the
        // conflict notice), as for any two not-live writers; else into the
        // note. Saved either way.
        const kept = await left.evaluate(async (words) => {
            const p = window.editor.storage.persistence
            const fs = p.options.fs
            const path = p.options.filepath
            const dir = path.split('/').slice(0, -1).join('/')
            const stem = path.split('/').pop().replace(/\.md$/, '')
            const names = (await fs.readDir(dir || '.')).map(([name]) => name).filter((name) => name === `${stem}.md` || name.startsWith(`${stem} (`))
            for (const name of names) if ((await fs.readFile(dir ? `${dir}/${name}` : name)).includes(words)) return name
            return null
        }, mine.trim())
        t.log(`the left-out holder's words saved in: ${kept}`)
        t.expect(kept !== null, 'its words saved in its share’s store (the note, or its conflict copy)')
        // Not live: the host's live note takes them by the share's sync, if
        // at all, not at once; logged, not asserted.
        t.log(`the left-out holder's words on the host now: ${(await textOf(host)).includes(mine.trim())}`)
        await t.shot(left, 'left-out')
    },
})

// ------------------------------------------------------------------------------
// chrome-2, item 1: the stray `s` in the settings file; a broken file said
// where a person looks, with the repair. (The stream's cases reach autosave
// through the save dot, which tabs-2 removed; autosave is on by default, so
// this case starts there.)
// ------------------------------------------------------------------------------

const FIELD = '.mac-titlebar .cm-toolbar-input'
const rowsOf = (page) => page.evaluate(() => [...document.querySelectorAll('.mac-titlebar .cm-search-results .cm-search-result-label')].map((r) => r.textContent.trim()))
const selectedOf = (page) => page.evaluate(() => document.querySelector('.mac-titlebar .cm-search-results .selected .cm-search-result-label')?.textContent.trim() ?? '')
const codeText = (page) => page.evaluate(() => window.editor.storage.persistence.codeView?.state.doc.toString() ?? '')
const settingsState = (page) => page.evaluate(async () => {
    const s = window.editor.storage.settings
    const fs = window.editor.storage.persistence.options.fs
    const path = s.file('device')
    return {
        problems: s.config.problems().map((p) => p.message.split('\n')[0]),
        trouble: s.trouble()?.message.split('\n')[0] ?? null,
        file: (await fs.exists(path)) ? await fs.readFile(path) : null,
        bak: (await fs.exists(`${path}.bak`)) ? await fs.readFile(`${path}.bak`) : null,
        view: window.editor.storage.persistence.codeView?.state.doc.toString() ?? null,
    }
})
async function settingsMode(page) {
    const field = page.locator(FIELD)
    await field.click()
    await page.keyboard.press('Control+KeyA')
    await typeKeys(page, 'setting')
    await waitFor(page, async () => (await field.inputValue()).startsWith('settings/'), 10_000, 'the settings/ mode')
    await waitFor(page, async () => (await rowsOf(page)).length > 0, 5000, 'the settings rows')
}
async function flipBySettingsMode(page, filter, row) {
    await settingsMode(page)
    await typeKeys(page, filter)
    await waitFor(page, async () => (await rowsOf(page)).some((r) => row.test(r)), 5000, `the row ${row}`)
    for (let i = 0; i < 8 && !row.test(await selectedOf(page)); i++) await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Escape')
}
async function settingsWritten(page) {
    await waitFor(page, async () => ((await stateOf(page))?.settings?.writing ?? 0) === 0, 15_000, 'the settings written')
    await idle(page)
}

scenarios.push({
    name: 'final-m5-chrome-2-1-stray-s-and-repair',
    tags: ['final-m5', 'final-m5-chrome-2', 'settings'],
    async run(t) {
        const page = await t.side('solo', '?ws')
        t.step('the settings mode: device first, the file second')
        await settingsMode(page)
        const rows = await rowsOf(page)
        t.log('rows:', JSON.stringify(rows.slice(0, 4)))
        t.expect(rows[1]?.startsWith('Open the settings file'), `the file's row second (${rows[1]})`)
        for (let i = 0; i < 40 && !(await selectedOf(page)).startsWith('Open the settings file'); i++) await page.keyboard.press('ArrowDown')
        await page.keyboard.press('Enter')
        await waitFor(page, async () => (await page.locator(FIELD).inputValue()).endsWith('.yaml'), 30_000, 'the settings file')
        await idle(page)

        t.step('a key half typed (a lone `s`) at the end, autosave on as it ships; a switch flipped meanwhile')
        await page.locator('.mac-window .ezco-mde-code-host .cm-content').click()
        await page.keyboard.press('Control+End')
        await frames(page)
        if ((await codeText(page)).split('\n').at(-1) !== '') await page.keyboard.press('Enter')
        await typeKeys(page, 's')
        await idle(page)
        await flipBySettingsMode(page, 'ellipsis', /Ellipsis/)
        await settingsWritten(page)
        let st = await settingsState(page)
        t.log('after the switch:', JSON.stringify(st))
        t.expect(!/(^|\n)s\n?$/.test(st.file ?? ''), 'the file as written has no lone s')
        t.expect(st.problems.length === 0 || /Repair/.test(st.trouble ?? ''), 'the file parses, or it says so with the repair')
        await t.shots('half-typed')

        t.step('the lone s saved by hand (⌘S): the file is broken; reloaded, the settings say so with the repair')
        await page.locator('.mac-window .ezco-mde-code-host .cm-content').click()
        await page.keyboard.press('Control+KeyS')
        await idle(page)
        await page.reload()
        await ready(page)
        await idle(page)
        st = await settingsState(page)
        t.log('reloaded:', JSON.stringify(st))
        await settingsMode(page)
        const broken = await rowsOf(page)
        t.log('rows:', JSON.stringify(broken.slice(0, 4)))
        if (st.problems.length) {
            t.expect(broken.some((r) => r.startsWith('Repair the settings file')), 'the repair row offered')
            t.expect(!/save dot/.test(st.trouble ?? ''), `the words name nothing that is gone (${st.trouble})`)
            await t.shots('broken-rows')
            for (let i = 0; i < 8 && !(await selectedOf(page)).startsWith('Repair'); i++) await page.keyboard.press('ArrowDown')
            await page.keyboard.press('Enter')
            await t.within(page, async () => (await settingsState(page)).problems.length === 0, 10_000, 'the file repaired')
            st = await settingsState(page)
            t.log('repaired:', JSON.stringify(st))
            t.expect((st.bak ?? '').includes('\ns'), 'the broken text kept in the .bak')
        } else t.log('the s did not break the file (nothing to repair)')
        await t.shots('repaired')
    },
})
