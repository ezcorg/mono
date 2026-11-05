// SPDX-License-Identifier: AGPL-3.0-only
// ==============================================================================
// Mission 4, stream `finish`: one matrix (items 2-4; item 1's cases stay in
// accept-live-components)
// ==============================================================================
//
// Two contexts and more over the dev server's relay (the host on `?ws`,
// joiners on `?join&ws`), real keys, clicks and pastes. Every wait is on
// the test surface (`editor.storage.testing.state()`): the live session's
// people, its away slots (`live.away`, one per share), the live envelopes
// received by share (`live.received`), the shares open (`share.all`), the
// toolbar's line (`toolbar.status`), the previews asked for.

import { openPage, pasteIntoNote, idle, runCommand, typeKeys, sharedPair, warmPreview, joinByToolbar, markdownOf, openFile, fileOpen, ready, shareNote, stateOf, statusOf, textOf, suggestedTextOf, typeAt, waitFor, caretsOf, titleBarOf } from './lib.mjs'

const rnd = () => Math.random().toString(36).slice(2, 7)
const squash = (s) => s.replace(/\s+/g, ' ').trim()
const visibleCarets = async (page) => (await caretsOf(page)).filter((c) => c.visible)
const lastParagraph = (page) => page.locator('.ezco-mde-body p').filter({ hasText: /\S/ }).last()
/** Where a person types in test.md: its first paragraph with text (its
 *  last is in a table or a task's code). */
const firstParagraph = (page) => page.locator('.ezco-mde-body p').filter({ hasText: /\S/ }).first()
/** The note's words and those suggested in it (a commenter's typing). */
const allTextOf = async (page) => (await textOf(page)) + (await suggestedTextOf(page))
/** The title bar's file search, until the note is open. */
const openNote = async (page, name) => {
    await openFile(page, name)
    await fileOpen(page, name)
    await idle(page)
}
const live = async (page) => (await stateOf(page))?.live
/** Whether `page`'s live peers count `key` here (or away, with `away`). */
const sees = async (page, key, away = false) => !!(await live(page))?.people.some((p) => p.key === key && p.away === away)
const hostKeyOf = (page) => page.evaluate(() => window.editor.storage.share.options.device.id)

// ------------------------------------------------------------------------------
// Item 1: the bounded look at critic5-first-click-other-made-twin
// ------------------------------------------------------------------------------

/**
 * The host’s half of the twin case, alone (no share, no joiner): tasks A
 * and B, End of A, Shift+Home, B’s text typed over the selection. If the
 * two tasks merge here too, the joiner's press is not the cause.
 */
const twinHostAlone = {
    name: 'finish-twin-host-shift-home-alone',
    tags: ['accept', 'finish', 'item-1'],
    async run(t) {
        const host = await t.host()
        const u = rnd()
        const items = (p) => p.locator('.ezco-mde-body li').filter({ hasText: new RegExp(`(Alpha|Bravo) ${u}`) })
        await typeAt(host, host.locator('.ezco-mde-body ol > li').nth(2).locator('p').last(), '')
        await host.keyboard.press('Enter')
        await host.keyboard.press('Enter')
        await typeKeys(host, `- [ ] Alpha ${u}`)
        await host.keyboard.press('Enter')
        await typeKeys(host, `Bravo ${u}`)
        await idle(host)
        await typeAt(host, items(host).first().locator('p').first(), '')
        await host.keyboard.press('Shift+Home')
        const sel = await host.evaluate(() => { const { from, to } = window.editor.state.selection; return { from, to, text: window.editor.state.doc.textBetween(from, to, '|', '[]'), parentFrom: window.editor.state.selection.$from.parent.type.name, parentTo: window.editor.state.selection.$to.parent.type.name } })
        t.log(`after Shift+Home: ${JSON.stringify(sel)}`)
        await typeKeys(host, `Bravo ${u}`)
        await idle(host)
        const lines = (await markdownOf(host)).split('\n').filter((l) => l.includes(u))
        t.log(`lines: ${JSON.stringify(lines)}`)
        t.eq(JSON.stringify(lines), JSON.stringify([`* [ ] Bravo ${u}`, `* [ ] Bravo ${u}`]), 'two tasks, both Bravo, unticked')
    },
}

/**
 * The twin case's two halves together, with or without the joiner's press:
 * the host, its caret at the end of task A, waits for the joiner at its
 * field, then Shift+Home and B’s text over A's, while the joiner's note
 * starts (`press`: the joiner presses B's box at the first frame, as
 * critic5-first-click-other-made-twin; `none`: it presses nothing).
 */
/** Why the twin case is `open` (here and critic5-first-click-other-made-twin). */
export const TWIN_OPEN = 'reproduced once (Firefox, a gate run), then failing 3 of 3 in Firefox in the m4 cleanup (Chromium 3 of 3 passing): the joiner’s replayed press on task B while the host retypes task A into B’s text ends with one ticked item holding both paragraphs, on both sides; the press is needed (finish-twin-concurrent-none passes), the host’s half alone is fine; not traced (m4 finish, item 1’s bounded hour)'

const twinConcurrent = (press) => ({
    name: `finish-twin-concurrent-${press}`,
    ...(press === 'press' ? { open: TWIN_OPEN } : {}),
    tags: ['accept', 'finish', 'item-1'],
    async run(t) {
        const host = await t.host()
        const u = rnd()
        const items = (p) => p.locator('.ezco-mde-body li').filter({ hasText: new RegExp(`(Alpha|Bravo) ${u}`) })
        await typeAt(host, host.locator('.ezco-mde-body ol > li').nth(2).locator('p').last(), '')
        await host.keyboard.press('Enter')
        await host.keyboard.press('Enter')
        await typeKeys(host, `- [ ] Alpha ${u}`)
        await host.keyboard.press('Enter')
        await typeKeys(host, `Bravo ${u}`)
        await idle(host)
        const link = await shareNote(host, 'edit')
        await host.keyboard.press('Escape')
        const peer = await t.peer()
        await typeAt(host, items(host).first().locator('p').first(), '')
        const changing = (async () => {
            await waitFor(peer, () => peer.evaluate(() => document.activeElement?.classList.contains('cm-toolbar-input')), 10_000, 'the peer at its field').catch(() => {})
            await host.keyboard.press('Shift+Home')
            await typeKeys(host, `Bravo ${u}`)
        })()
        await joinBlind(peer, link, true)
        await waitFor(peer, async () => (await items(peer).count()) >= 2, 10_000, 'the tasks on the peer')
        if (press === 'press') await items(peer).nth(1).locator('input[type=checkbox]').click()
        await changing
        await idle(peer)
        await idle(host)
        await t.settled([host, peer])
        const lines = async (p) => (await markdownOf(p)).split('\n').filter((l) => l.includes(u))
        t.log(`host ${JSON.stringify(await lines(host))} peer ${JSON.stringify(await lines(peer))}`)
        t.eq((await lines(host)).filter((l) => /^\* \[[ x]\] /.test(l)).length, 2, 'two tasks on the host')
        t.eq(JSON.stringify(await lines(peer)), JSON.stringify(await lines(host)), 'the peer the same')
    },
})

// ------------------------------------------------------------------------------
// Item 2: several concurrent shares per editor
// ------------------------------------------------------------------------------

/**
 * The host shares sharing.md with peer A and test.md with peer B and goes
 * between the two notes, typing in each; each peer types in its own. From
 * each peer's side: the live envelopes it received all came on its own
 * share's channel and name its own note (never the other's id), its note
 * holds none of the other's words, it draws no caret of the other peer
 * and knows only the host. The host sees each share's peer in its own
 * note only, and its detail lists the other share.
 */
const twoSharesWire = (rights) => ({
    name: `finish-two-shares-wire-${rights}`,
    tags: ['accept', 'finish', 'item-2', '5b'],
    async run(t) {
        const host = await t.host()
        const hostKey = await hostKeyOf(host)
        t.step('the host shares sharing.md with peer A')
        const linkA = await shareNote(host, rights)
        await host.keyboard.press('Escape')
        const peerA = await t.peer()
        await joinByToolbar(peerA, linkA)
        await t.within(peerA, async () => (await live(peerA))?.ready, 10_000, 'peer A live')
        const docA = (await live(host))?.docId
        t.step('the host opens test.md and shares it with peer B')
        await openNote(host, 'test.md')
        await t.within(peerA, () => sees(peerA, hostKey, true), 5000, 'peer A sees the host away')
        const linkB = await shareNote(host, rights)
        await host.keyboard.press('Escape')
        t.expect(linkB !== linkA, 'a second link')
        const peerB = await t.side('peer2')
        await joinByToolbar(peerB, linkB)
        await t.within(peerB, async () => (await live(peerB))?.ready, 10_000, 'peer B live')
        await t.within(host, async () => (await live(host))?.on && (await live(host))?.docId !== docA, 10_000, 'the host live on test.md')
        const docB = (await live(host))?.docId
        const vaultHead = () => host.evaluate(() => window.editor.storage.share.options.vault.fs.readFile('test.md').then((t) => String(t).slice(0, 60)).catch((e) => String(e)))
        t.log(`vault test.md before: ${JSON.stringify(await vaultHead())}`)
        t.log(`docs: A ${docA} B ${docB}; host shares ${JSON.stringify((await stateOf(host))?.share?.all)}`)
        t.eq((await stateOf(host))?.share?.all?.length, 2, 'two shares open on the host')
        t.eq(JSON.stringify((await live(host))?.away?.map((slot) => slot.docId)), JSON.stringify([docA]), 'sharing.md left live, its slot kept')
        t.expect(await sees(peerA, hostKey, true), 'peer A still sees the host, away (not gone)')

        const inB = ` host in B ${rnd()}`
        const fromB = ` peer B ${rnd()}`
        t.step('the host and peer B type in test.md')
        await typeAt(host, firstParagraph(host), inB)
        await t.within(peerB, async () => (await textOf(peerB)).includes(inB.trim()), 5000, 'peer B shows the host’s words')
        await typeAt(peerB, firstParagraph(peerB), fromB)
        await t.within(host, async () => (await allTextOf(host)).includes(fromB.trim()), 5000, 'the host shows peer B’s words (or suggestion)')
        await t.settled([host, peerB])
        await idle(peerA)

        t.step('the host goes back to sharing.md; it and peer A type there')
        await openNote(host, 'sharing.md')
        await t.within(host, async () => (await live(host))?.docId === docA && (await live(host))?.ready, 8000, 'the host live on sharing.md again')
        await t.within(peerA, () => sees(peerA, hostKey, false), 8000, 'peer A sees the host back')
        await t.within(peerB, () => sees(peerB, hostKey, true), 8000, 'peer B sees the host away (not gone)')
        const inA = ` host in A ${rnd()}`
        const fromA = ` peer A ${rnd()}`
        await typeAt(host, lastParagraph(host), inA)
        await t.within(peerA, async () => (await textOf(peerA)).includes(inA.trim()), 5000, 'peer A shows the host’s words')
        await typeAt(peerA, lastParagraph(peerA), fromA)
        await t.within(host, async () => (await allTextOf(host)).includes(fromA.trim()), 5000, 'the host shows peer A’s words (or suggestion)')
        await t.settled([host, peerA])
        await idle(peerB)
        await t.shots('both-typed')

        t.step('from each peer’s side, nothing of the other share arrived')
        for (const [side, page, own, other, foreign] of [['A', peerA, docA, docB, [inB, fromB]], ['B', peerB, docB, docA, [inA, fromA]]]) {
            const state = await stateOf(page)
            const wire = state?.live?.received ?? []
            const shareId = state?.share?.id
            t.log(`peer ${side}: ${wire.length} envelopes, docs ${JSON.stringify([...new Set(wire.map((e) => e.doc))])}, shares ${JSON.stringify([...new Set(wire.map((e) => e.share))])}`)
            t.expect(wire.length > 0, `peer ${side} received envelopes (the record works)`)
            t.expect(wire.every((e) => e.share === shareId), `peer ${side}: every envelope on its own share’s channel`)
            t.expect(!wire.some((e) => e.doc === other), `peer ${side}: no envelope names the other note`)
            t.expect(wire.some((e) => e.doc === own), `peer ${side}: its own note’s envelopes`)
            const words = (await markdownOf(page)) + (await suggestedTextOf(page))
            t.expect(foreign.every((w) => !words.includes(w.trim())), `peer ${side}: none of the other note’s words`)
            t.eq((await visibleCarets(page)).filter((c) => c.key !== hostKey).length, 0, `peer ${side}: no caret but the host’s`)
            t.eq(JSON.stringify(state?.live?.people.map((p) => p.key)), JSON.stringify([hostKey]), `peer ${side}: knows the host only`)
            t.eq(state?.share?.all?.length, 1, `peer ${side}: one share`)
        }
        const hostWire = (await live(host))?.received ?? []
        const idA = (await stateOf(host))?.share?.all?.find((s) => s.entry === 'sharing.md')?.id
        const idB = (await stateOf(host))?.share?.all?.find((s) => s.entry === 'test.md')?.id
        t.expect(hostWire.filter((e) => e.share === idA).every((e) => e.doc !== docB), 'the host: sharing.md’s channel carried nothing of test.md')
        t.expect(hostWire.filter((e) => e.share === idB).every((e) => e.doc !== docA), 'the host: test.md’s channel carried nothing of sharing.md')

        t.step('the host’s detail lists the other share')
        const status = await statusOf(host)
        t.log(`host status ${status}`)
        t.expect(!/away from the live note/.test(status ?? ''), 'the host’s status: live on this note, not away')
        await host.locator('.ezco-mde-live-status').click()
        const other = await waitFor(host, () => host.evaluate(() => [...document.querySelectorAll('.ezco-mde-live-pane-other')].map((el) => el.textContent)), 3000, 'the detail’s other-share line').catch(() => null)
        t.log(`detail: ${JSON.stringify(other)}`)
        t.expect(other?.length === 1 && /^Also shared: test\.md · 1 peer · live, away$/.test(other[0]), 'the detail: “Also shared: test.md · 1 peer · live, away”')
        await t.shot(host, 'detail')
        await host.keyboard.press('Escape')
    },
})

/**
 * The host with two shares open reloads: both are reopened; live again on
 * sharing.md (shown); test.md goes live when opened (its share kept live);
 * each peer sees the host in its own note again, nothing crossing.
 */
const twoSharesHostReload = {
    name: 'finish-two-shares-host-reload',
    tags: ['accept', 'finish', 'item-2'],
    async run(t) {
        const host = await t.host()
        const hostKey = await hostKeyOf(host)
        const linkA = await shareNote(host, 'edit')
        await host.keyboard.press('Escape')
        const peerA = await t.peer()
        await joinByToolbar(peerA, linkA)
        await t.within(peerA, async () => (await live(peerA))?.ready, 10_000, 'peer A live')
        // The second note is one the host writes now: the harness writes
        // the demo's seeds again on every load (`ezco-demo-seeds` removed),
        // so a seeded note without an id of its own (test.md) comes back
        // from a reload as another live note (a new id).
        t.step('the host writes a note of its own and shares it with peer B')
        const tag = rnd()
        const name = `second-${tag}.md`
        const field = host.locator('.mac-titlebar .cm-toolbar-input').first()
        await field.click()
        await host.keyboard.press('Control+KeyA')
        await typeKeys(host, name)
        await waitFor(host, () => host.evaluate(() => [...document.querySelectorAll('.cm-search-result-label')].some((r) => r.textContent?.startsWith('Create new file'))), 5000, 'Create new file')
        await host.locator('.cm-search-result-label', { hasText: 'Create new file' }).first().click()
        await waitFor(host, () => host.evaluate(() => document.activeElement?.classList.contains('ezco-mde-body')), 10_000, 'the new note to take the focus')
        await typeKeys(host, `# Second ${tag}\nThe second note's first line.`)
        await idle(host)
        const linkB = await shareNote(host, 'edit')
        await host.keyboard.press('Escape')
        const peerB = await t.side('peer2')
        await joinByToolbar(peerB, linkB)
        await t.within(peerB, async () => (await textOf(peerB)).includes(`Second ${tag}`) && (await live(peerB))?.ready && (await sees(peerB, hostKey)), 10_000, 'peer B live with the host')
        const docB = (await live(host))?.docId
        await openNote(host, 'sharing.md')
        await t.within(peerA, () => sees(peerA, hostKey), 8000, 'peer A sees the host back')
        t.step('the host reloads')
        await host.reload({ waitUntil: 'domcontentloaded' })
        await ready(host, { withText: true })
        await t.within(host, async () => (await stateOf(host))?.share?.all?.length === 2, 10_000, 'both shares open again')
        await t.within(host, async () => (await live(host))?.ready, 10_000, 'the host live again on sharing.md')
        await t.within(peerA, () => sees(peerA, hostKey), 10_000, 'peer A sees the host here again')
        await t.within(peerA, async () => (await visibleCarets(peerA)).length === 1, 8000, 'peer A draws the host’s caret')
        const back = ` host back ${rnd()}`
        await typeAt(host, lastParagraph(host), back)
        await t.within(peerA, async () => (await textOf(peerA)).includes(back.trim()), 5000, 'peer A shows the host’s words')
        t.step('the host opens its second note: live there too (kept live)')
        await openNote(host, name)
        await t.within(host, async () => (await live(host))?.on && (await live(host))?.ready, 10_000, 'the host live on the second note')
        t.eq((await live(host))?.docId, docB, 'the same live note as before the reload')
        await t.within(peerB, () => sees(peerB, hostKey), 10_000, 'peer B sees the host here')
        await t.within(peerA, () => sees(peerA, hostKey, true), 8000, 'peer A sees the host away')
        const inB = ` host in B again ${rnd()}`
        await typeAt(host, lastParagraph(host), inB)
        await t.within(peerB, async () => (await textOf(peerB)).includes(inB.trim()), 5000, 'peer B shows the host’s words')
        await t.settled([host, peerB])
        await idle(peerA)
        t.expect(!(await textOf(peerA)).includes(inB.trim()), 'peer A never shows them')
        t.expect(!(await textOf(peerB)).includes(back.trim()), 'peer B never shows sharing.md’s words')
        await t.shots('reloaded')
    },
}

/**
 * A joiner holding two links (both of one host): each joined in turn,
 * the second leaves the first's note live (away); a reload joins both
 * again (the kept list), the last one shown and live; the first link
 * pasted again brings its note back live, the host seeing the joiner in
 * that note and away from the other.
 */
const twoLinksJoinerReload = {
    name: 'finish-two-links-joiner-reload',
    tags: ['accept', 'finish', 'item-2'],
    async run(t) {
        const host = await t.host()
        const linkA = await shareNote(host, 'edit')
        await host.keyboard.press('Escape')
        const peer = await t.peer()
        const peerKey = await hostKeyOf(peer)
        t.step('the peer joins sharing.md, then (the host on test.md) test.md')
        await joinByToolbar(peer, linkA)
        await t.within(peer, async () => (await live(peer))?.ready, 10_000, 'live on sharing.md')
        await t.within(host, () => sees(host, peerKey), 8000, 'the host sees the peer in sharing.md')
        await openNote(host, 'test.md')
        const linkB = await shareNote(host, 'edit')
        await host.keyboard.press('Escape')
        // (A joiner reaching a share whose host is away from its note does
        // not go live until the host is back: nobody holds the live
        // document to give it. So the second link is joined with the host
        // on its note.)
        await joinByToolbar(peer, linkB)
        if (!(await t.within(peer, async () => (await textOf(peer)).includes('Link previews') && (await live(peer))?.ready, 10_000, 'live on test.md'))) {
            const st = await stateOf(peer)
            t.log(`not live on test.md: ${JSON.stringify({ file: st?.file?.path, on: st?.live?.on, ready: st?.live?.ready, people: st?.live?.people, away: st?.live?.away, docId: st?.live?.docId, busy: st?.busy, field: st?.toolbar })}`)
        }
        t.eq((await stateOf(peer))?.share?.all?.length, 2, 'two shares on the peer')
        t.eq((await live(peer))?.away?.length, 1, 'sharing.md left live on the peer')
        await t.within(host, () => sees(host, peerKey), 8000, 'the host (on test.md) sees the peer here')
        t.step('the peer reloads')
        await peer.reload({ waitUntil: 'domcontentloaded' })
        await ready(peer)
        await t.within(peer, async () => (await stateOf(peer))?.share?.all?.length === 2, 20_000, 'both links joined again')
        await t.within(peer, async () => (await textOf(peer)).includes('Link previews') && (await live(peer))?.ready, 15_000, 'test.md shown and live again')
        await t.within(host, () => sees(host, peerKey), 10_000, 'the host sees the peer here again')
        await t.within(host, async () => (await visibleCarets(host)).length === 1, 8000, 'one peer caret on the host')
        t.log(`peer after reload: ${JSON.stringify({ field: (await titleBarOf(peer)).field, away: (await live(peer))?.away })}`)
        t.step('the peer pastes the first link again')
        await joinByToolbar(peer, linkA)
        await t.within(peer, async () => (await textOf(peer)).includes('Sharing a note') && (await live(peer))?.ready, 10_000, 'sharing.md shown and live')
        await t.within(host, () => sees(host, peerKey, true), 8000, 'the host (on test.md) sees the peer away')
        await t.within(host, async () => /1 peer elsewhere in the share/.test((await statusOf(host)) ?? ''), 5000, 'the host’s status: “1 peer elsewhere in the share”')
        const words = ` peer in A ${rnd()}`
        await typeAt(peer, lastParagraph(peer), words)
        await idle(peer)
        await idle(host)
        await t.within(host, async () => (await host.evaluate(() => window.editor.storage.share.state.share.log.head('sharing.md').then(() => true))), 5000, 'the host’s share holds sharing.md')
        t.expect(!(await textOf(host)).includes(words.trim()), 'the host’s test.md never shows the words typed in sharing.md')
        await t.shots('first-again')
    },
}

/** "Share this note…" twice on one note: one share, and the dialog says so. */
const shareTwice = {
    name: 'finish-share-twice-one-share',
    tags: ['accept', 'finish', 'item-2'],
    async run(t) {
        const host = await t.host()
        const first = await shareNote(host, 'edit')
        const foot1 = await host.locator('.ezco-mde-share-hint').textContent()
        await host.keyboard.press('Escape')
        const second = await shareNote(host, 'comment')
        const foot2 = await host.locator('.ezco-mde-share-hint').textContent()
        await t.shot(host, 'shared-again')
        await host.keyboard.press('Escape')
        const idOf = (link) => /[#&]share=([^&]+)/.exec(link)?.[1]
        t.log(`links ${first} / ${second}; foots ${JSON.stringify([foot1, foot2])}`)
        t.eq(idOf(second), idOf(first), 'the same share')
        t.expect(second !== first, 'a link of other rights')
        t.eq((await stateOf(host))?.share?.all?.length, 1, 'one share open')
        t.expect(!/Shared already/.test(foot1 ?? ''), 'the first time: a new share')
        t.expect(/^Shared already/.test(foot2 ?? ''), 'the second: “Shared already: a link of the same share”')
    },
}

// ------------------------------------------------------------------------------
// Item 3: a commenter's blind keys after Enter on a share link
// ------------------------------------------------------------------------------

const titleField = (page) => page.locator('.mac-titlebar .cm-toolbar-input').first()
const focusOf = (page) => page.evaluate(() => (document.activeElement?.closest('.ezco-mde-body') ? 'note' : document.activeElement?.classList.contains('cm-toolbar-input') ? 'field' : (document.activeElement?.tagName ?? 'none').toLowerCase()))

/** Paste `link` into the title bar and press Enter; with `firstFrame`,
 *  return once the joined note shows, else at once. */
async function joinBlind(page, link, firstFrame) {
    const { pasteText } = await import('./lib.mjs')
    await titleField(page).click()
    await pasteText(page, link)
    await waitFor(page, () => page.evaluate(() => [...document.querySelectorAll('.cm-search-results .cm-search-result.selected, .cm-search-results [aria-selected="true"]')].some((row) => /Open share link/.test(row.textContent ?? ''))), 5000, 'the "Open share link" prompt')
    await page.keyboard.press('Enter')
    if (firstFrame) await waitFor(page, async () => (await textOf(page)).trim().length > 0, 30_000, 'the joined note’s first frame')
}

const blindKeys = (rights, when) => ({
    // Keys typed blind right after Enter on a share link: an editor's reach
    // the note once the join has put the focus there; a commenter's note
    // takes no focus, the keys stay in the field, and the field says why
    // (they once went nowhere without a word).
    name: `finish-blind-keys-${rights}-${when}`,
    tags: ['accept', 'finish', 'item-3'],
    async run(t) {
        const host = await t.host()
        const peer = await t.peer()
        const link = await shareNote(host, rights)
        await host.keyboard.press('Escape')
        const keys = `k${rnd()}`
        await joinBlind(peer, link, when === 'first-frame')
        const focus = await focusOf(peer)
        await peer.keyboard.type(keys)
        await waitFor(peer, async () => (await textOf(peer)).trim().length > 0, 30_000, 'the joined note')
        await idle(peer)
        await t.settled([host, peer])
        const state = await stateOf(peer)
        const inPeer = ((await markdownOf(peer)) + (await suggestedTextOf(peer))).split(keys).length - 1
        const inHost = ((await markdownOf(host)) + (await suggestedTextOf(host))).split(keys).length - 1
        t.log(`focus at the keys: ${focus}, now ${await focusOf(peer)}; peer ${inPeer}× host ${inHost}×; field ${JSON.stringify(state?.toolbar)}`)
        // An editor's join puts the focus in its note by the first frame.
        if (rights === 'edit') t.eq(focus, 'note', 'the editor’s note has the focus at the keys')
        if (rights === 'edit') {
            t.eq(inPeer, 1, 'the editor’s keys in its note once')
            t.eq(inHost, 1, 'and on the host once')
        } else {
            t.eq(inPeer, 0, 'none of the keys in the peer’s note')
            t.eq(inHost, 0, 'none on the host')
        }
        if (rights === 'comment') {
            await t.within(peer, async () => /^Joined as a commenter/.test((await stateOf(peer))?.toolbar?.status ?? ''), 5000, 'the field says: joined as a commenter, click into the note to suggest')
            t.log(`the word: ${JSON.stringify((await stateOf(peer))?.toolbar?.status)}`)
        }
        await t.within(peer, async () => (await titleField(peer).inputValue()) === 'sharing.md', 8000, 'the field names the note')
        await t.shots('keys')
    },
})

// ------------------------------------------------------------------------------
// Item 4: link previews, the harness's own target and the receiving side
// ------------------------------------------------------------------------------

/** The harness's preview target (`PREVIEW_FIXTURE`, link-preview-server.ts). */
const FIXTURE = 'https://preview.example.com/'

/** The note's own-line link cards drawn, by URL. */
const previewTyped = (rights) => ({
    // A peer types a URL on a line of its own, a key at a time, live: the
    // host's editor asks its host for that URL's preview once, when it has
    // stood still, not for each part as it arrived (`https://p`,
    // `https://pre`, …: the half-typed URLs once fetched, SESSION.md).
    name: `finish-preview-typed-live-${rights}`,
    tags: ['accept', 'finish', 'item-4'],
    async run(t) {
        const { host, peer } = await sharedPair(t, rights)
        await t.within(peer, async () => (await live(peer))?.ready, 10_000, 'the peer live')
        await t.settled([host, peer])
        const url = `${FIXTURE}typed-${rnd()}`
        t.step('the peer types the URL on a new line, a key at a time')
        // A paragraph of its own after the note's list (End of its last
        // item, Enter, Enter on the empty item leaves the list).
        await typeAt(peer, peer.locator('.ezco-mde-body ol > li').last().locator('p').last(), '')
        await peer.keyboard.press('Enter')
        await peer.keyboard.press('Enter')
        // In pieces, each a live change reaching the host before the next
        // is typed (as a person typing a URL at a word's pace makes them):
        // waited for on the host's note, no clock. (Not `settled`: that
        // waits for more than the change, and a piece left two seconds is
        // a URL stopped at, fetched rightly.)
        for (let at = 0; at < url.length; at += 7) {
            const typed = url.slice(0, at + 7)
            // A key at a time (the brief's "character by character").
            for (const key of url.slice(at, at + 7)) await peer.keyboard.press(key === ' ' ? 'Space' : key)
            await waitFor(host, async () => ((await markdownOf(host)) + (await suggestedTextOf(host))).includes(typed), 5000, `the host has ${typed}`)
        }
        await peer.keyboard.press('Enter')
        await idle(peer)
        await t.settled([host, peer])
        await idle(host)
        // Asked once the URL has stood still for the flush pause, after the
        // last change: waited for on the host's record of what it asked.
        const askedFor = async () => ((await stateOf(host))?.previewsAsked ?? []).includes(url)
        await t.within(host, askedFor, 6000, rights === 'edit' ? 'the host asks for the URL’s preview' : 'the host asks for the suggested URL’s preview')
        const asked = ((await stateOf(host))?.previewsAsked ?? []).filter((u) => u.includes('preview.') || (u.startsWith('http') && url.startsWith(u)))
        t.log(`the host's lines: ${JSON.stringify((await markdownOf(host)).split('\n').filter((l) => l.includes('preview.example')))}`)
        t.log(`the host asked for: ${JSON.stringify(asked)}; the peer for ${JSON.stringify(((await stateOf(peer))?.previewsAsked ?? []).filter((u) => url.startsWith(u)))}`)
        // (A commenter's URL is a suggestion, drawn beside the note: the
        // host may ask for it once or not at all, never for a part.)
        t.eq(JSON.stringify(asked), JSON.stringify([url]), 'the host asked for the whole URL once, for no part of it')
        if (rights === 'edit') await t.within(host, async () => (await host.locator('.ezco-mde-body .ezco-mde-link-card').count()) > 0, 5000, 'the host draws its card')
        await t.shots('typed')
    },
})

const previewRealNetwork = {
    // The one case on the real network (the fixture stands for it in the
    // gate): https://ogp.me/'s card, fetched by the dev server through
    // this machine's proxy. `slow`: run with `--slow` or by its name.
    name: 'finish-preview-real-network',
    tags: ['accept', 'finish', 'item-4', 'net'],
    slow: true,
    async run(t) {
        const host = await t.host()
        t.expect(await warmPreview(host, 'https://ogp.me/'), 'the dev server fetched ogp.me’s preview')
        await openNote(host, 'test.md')
        await t.within(host, async () => (await host.locator('.ezco-mde-body .ezco-mde-link-card').count()) > 0, 20_000, 'test.md’s card under https://ogp.me/')
        await t.shot(host, 'ogp')
    },
}


// ------------------------------------------------------------------------------
// Critic: a joiner holding two links leaves one
// ------------------------------------------------------------------------------

/**
 * A joiner with a vault of its own (`?ws`) holds two links: sharing.md
 * (share A) and test.md (share B). It leaves share B (Commands, Leave
 * share): back on its own files, its own sharing.md shown, share A still
 * open here. Its own sharing.md is not share A's note (another file, in
 * its own vault), yet share A's `inShare` matches it by path: the joiner
 * types private words there and goes live. None of them may reach the
 * host (its note, its share's store) on its return to sharing.md.
 */
const criticLeaveOneOwnNote = {
    name: 'finish-critic-leave-one-own-note',
    tags: ['accept', 'finish', 'item-2', '5b', 'critic'],
    async run(t) {
        const host = await t.host()
        const linkA = await shareNote(host, 'edit')
        await host.keyboard.press('Escape')
        const joiner = await t.side('peer', '?ws')
        await joinByToolbar(joiner, linkA)
        await t.within(joiner, async () => (await live(joiner))?.ready, 10_000, 'the joiner live on sharing.md')
        await openNote(host, 'test.md')
        const linkB = await shareNote(host, 'edit')
        await host.keyboard.press('Escape')
        await joinByToolbar(joiner, linkB)
        await t.within(joiner, async () => (await textOf(joiner)).includes('Link previews') && (await live(joiner))?.ready, 10_000, 'the joiner live on test.md')
        t.eq((await stateOf(joiner))?.share?.all?.length, 2, 'two shares on the joiner')
        t.step('the joiner leaves share B: back on its own files')
        await idle(joiner)
        await runCommand(joiner, 'Leave share')
        await t.within(joiner, () => joiner.evaluate(() => window.editor.storage.persistence.options.fs === window.editor.storage.share.options.vault.fs), 8000, 'the joiner on its own files')
        await idle(joiner)
        const after = await stateOf(joiner)
        t.log(`joiner after leaving: file ${after?.file?.path} share ${JSON.stringify(after?.share)} live ${after?.live?.on}`)
        if (after?.file?.path !== 'sharing.md') await openNote(joiner, 'sharing.md')
        const secret = ` private to the joiner ${rnd()}`
        await typeAt(joiner, lastParagraph(joiner), secret)
        await idle(joiner)
        const mayGo = await joiner.evaluate(() => window.editor.storage.liveSession.mayGoLive())
        t.log(`joiner's own sharing.md may go live: ${mayGo}; live ${(await live(joiner))?.on}`)
        if (!(await live(joiner))?.on && mayGo) {
            await runCommand(joiner, 'Edit live')
            await waitFor(joiner, async () => (await live(joiner))?.on, 8000, 'the joiner live').catch(() => {})
        }
        t.log(`joiner live on its own note: ${(await live(joiner))?.on} share ${(await stateOf(joiner))?.share?.id}`)
        await idle(joiner)
        t.step('the host comes back to sharing.md')
        await openNote(host, 'sharing.md')
        await t.within(host, async () => (await live(host))?.ready, 10_000, 'the host live on sharing.md')
        // A positive marker before the negative: the host's own words reach
        // the share A store (and any live peer) and settle.
        await typeAt(host, lastParagraph(host), ` host back ${rnd()}`)
        await idle(host)
        await idle(joiner)
        await t.settled([host, joiner]).catch(() => {})
        const hostText = (await markdownOf(host)) + (await suggestedTextOf(host))
        const hostStore = await host.evaluate(async () => {
            const states = window.editor.storage.share.shares()
            const out = []
            for (const st of states) out.push(String(await st.share.store.readFile('sharing.md').catch(() => '')))
            return out.join('\n')
        })
        t.log(`host has the private words: note ${hostText.includes(secret.trim())} store ${hostStore.includes(secret.trim())}`)
        await t.shots('after')
        t.expect(!mayGo, 'the joiner’s own sharing.md (not the share’s note) may not go live on share A')
        t.expect(!hostText.includes(secret.trim()) && !hostStore.includes(secret.trim()), 'none of the joiner’s private words on the host')
    },
}

/**
 * A commenter joins from the field (Enter on the link) and, keyboard
 * first, Tabs to the title bar's field to look for another file: the
 * blind-key watch (toolbar.ts) still holds keys typed in any toolbar
 * field until a click, a shortcut or the note's focus, so the search
 * typed by keyboard alone goes nowhere, and the field tells a keyboard
 * person to click. (Chromium's Tab from the page's body lands on the
 * field at once; Firefox's goes through the note first, whose focus ends
 * the watch, so the case passes there: the browser's Tab order, not a
 * different editor.)
 */
const criticBlindKeysTabToField = {
    name: 'finish-critic-blind-keys-tab-to-field',
    tags: ['accept', 'finish', 'item-3', 'critic'],
    async run(t) {
        const host = await t.host()
        const peer = await t.peer()
        const link = await shareNote(host, 'comment')
        await host.keyboard.press('Escape')
        await joinBlind(peer, link, true)
        await t.within(peer, async () => (await live(peer))?.ready, 10_000, 'the commenter live')
        await t.within(peer, async () => (await titleField(peer).inputValue()) === 'sharing.md', 8000, 'the field names the note')
        await idle(peer)
        t.log(`focus after the join: ${await focusOf(peer)}`)
        t.step('Tab (or Shift+Tab) to the field, keyboard only')
        const path = []
        for (let i = 0; i < 24 && (await focusOf(peer)) !== 'field'; i++) {
            await peer.keyboard.press(i < 12 ? 'Tab' : 'Shift+Tab')
            path.push(await peer.evaluate(() => document.activeElement?.className || document.activeElement?.tagName))
        }
        t.log(`tab path: ${JSON.stringify(path)}`)
        t.eq(await focusOf(peer), 'field', 'the field reached by keyboard')
        const before = await titleField(peer).inputValue()
        await peer.keyboard.type('test')
        await idle(peer)
        const after = await titleField(peer).inputValue()
        t.log(`field before ${JSON.stringify(before)} after ${JSON.stringify(after)} status ${JSON.stringify((await stateOf(peer))?.toolbar?.status)}`)
        await t.shots('tabbed')
        t.expect(after.includes('test'), 'the keys typed in the field reached it')
    },
}

export const scenarios = [
    twinHostAlone, twinConcurrent('press'), twinConcurrent('none'),
    previewTyped('edit'), previewTyped('comment'), previewRealNetwork,
    twoSharesWire('edit'), twoSharesWire('comment'), twoSharesHostReload, twoLinksJoinerReload, shareTwice,
    blindKeys('comment', 'after-enter'), blindKeys('comment', 'first-frame'), blindKeys('edit', 'first-frame'),
    criticLeaveOneOwnNote, criticBlindKeysTabToField,
]

// ==============================================================================
// The acceptance pass (2026-11-04): the items as the maintainer tries them,
// and at most three neighbours each (`accept-fn-*`)
// ==============================================================================
//
// Written by the acceptance pass without reading the stream's code: only
// what a person does (keys, clicks, a double-click, a paste) and what each
// side shows, read off the page and its test surface.

/** Where the word `word` is drawn in the note (the middle of its box). */
const wordAt = (page, word) =>
    page.evaluate((w) => {
        const body = document.querySelector('.ezco-mde-body')
        const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
            const at = n.textContent.indexOf(w)
            if (at < 0) continue
            const range = document.createRange()
            range.setStart(n, at)
            range.setEnd(n, at + w.length)
            const box = range.getBoundingClientRect()
            if (box.width > 0) return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
        }
        return null
    }, word)
const count = (hay, needle) => hay.split(needle).length - 1
const wordsOf = async (page) => (await markdownOf(page)) + (await suggestedTextOf(page))
/** A new paragraph after the shared note's list (End of item 3, Enter,
 *  Enter leaves the list). */
async function afterList(page) {
    await typeAt(page, page.locator('.ezco-mde-body ol > li').nth(2).locator('p').last(), '')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Enter')
}
/** The live status's detail opened, its text read, closed again. */
async function detailOf(page) {
    await page.locator('.ezco-mde-live-status').click()
    const text = await waitFor(page, () => page.evaluate(() => { const m = document.querySelector('.ezco-mde-live-pane'); return m && m.getBoundingClientRect().height > 0 ? m.innerText : null }), 3000, 'the live detail').catch(() => null)
    return text
}

// ------------------------------------------------------------------------------
// Item 1: a selection made while the joined note starts, typed over
// ------------------------------------------------------------------------------

/** `how`: `dblclick` (the item: a double-click on a word, a new word typed),
 *  `comment` (the same as a commenter: one suggestion replacing it),
 *  `keys` (the word selected by Ctrl+Shift+← after a click at its end). */
const fnSelectionAtJoin = (how) => ({
    name: `accept-fn-select-at-join-${how}`,
    tags: ['accept', 'accept-fn', 'item-1'],
    async run(t) {
        const host = await t.host()
        const u = rnd()
        const old = `zebra${u}`
        const neu = `lion${rnd()}`
        t.step('the host writes a sentence with a word to replace')
        await afterList(host)
        await typeKeys(host, `Before ${old} after.`)
        await idle(host)
        const link = await shareNote(host, how === 'comment' ? 'comment' : 'edit')
        await host.keyboard.press('Escape')
        const peer = await t.peer()
        t.step('the peer joins and, at the first frame, selects the word and types over it')
        await joinBlind(peer, link, false)
        const box0 = await waitFor(peer, () => wordAt(peer, old), 30_000, 'the word drawn on the peer')
        // `keys-settled`: the control for `keys` (the same keys once the
        // joined note is live and idle): whether the keys select the word.
        if (how === 'keys-settled') {
            await t.within(peer, async () => (await live(peer))?.ready, 10_000, 'the peer live')
            await idle(peer)
        }
        const box = how === 'keys-settled' ? await wordAt(peer, old) : box0
        const held = (await stateOf(peer))?.file?.loading
        if (how.startsWith('keys')) {
            await peer.mouse.click(box.x + 200, box.y) // past the sentence's end: the caret at the line's end
            await peer.keyboard.press('End')
            await peer.keyboard.press('ArrowLeft') // before "."
            for (let i = 0; i < 'after'.length; i++) await peer.keyboard.press('ArrowLeft')
            await peer.keyboard.press('ArrowLeft') // before the space
            await peer.keyboard.press('Control+Shift+ArrowLeft')
        } else {
            await peer.mouse.dblclick(box.x, box.y)
        }
        await peer.keyboard.type(neu)
        t.log(`input held at the selection: ${held}`)
        await idle(peer)
        await t.settled([host, peer], 15_000)
        await t.shots('typed-over')
        for (const [side, page] of [['host', host], ['peer', peer]]) {
            const md = await markdownOf(page)
            const all = await wordsOf(page)
            const line = md.split('\n').find((l) => l.startsWith('Before ') && l.endsWith(' after.'))
            t.log(`${side}: ${JSON.stringify(line)} suggested ${JSON.stringify(await suggestedTextOf(page))}`)
            t.eq(count(all, neu), 1, `${side}: the new word once`)
            if (how === 'comment' && side === 'host') {
                t.expect((await suggestedTextOf(page)).includes(neu) && (await suggestedTextOf(page)).includes(old), `${side}: as a suggestion (the word struck, the new one proposed)`)
            } else if (how === 'comment') {
                t.eq(line, `Before ${neu} after.`, `${side}: the commenter's note shows the word replaced, once`)
            } else {
                t.eq(line, `Before ${neu} after.`, `${side}: the word replaced, once`)
            }
        }
    },
})

/** critic5-first-click-other-made-twin as the maintainer says it: the
 *  host turns task A's text into B's while the joiner presses B's box. */
const fnTwin = {
    name: 'accept-fn-twin-press',
    tags: ['accept', 'accept-fn', 'item-1'],
    async run(t) {
        const host = await t.host()
        const u = rnd()
        await afterList(host)
        await typeKeys(host, `- [ ] Alpha ${u}`)
        await host.keyboard.press('Enter')
        await typeKeys(host, `Bravo ${u}`)
        await idle(host)
        const link = await shareNote(host, 'edit')
        await host.keyboard.press('Escape')
        const peer = await t.peer()
        const items = (p) => p.locator('.ezco-mde-body li').filter({ hasText: new RegExp(`(Alpha|Bravo) ${u}`) })
        await typeAt(host, items(host).first().locator('p').first(), '')
        const changing = (async () => {
            await waitFor(peer, () => peer.evaluate(() => document.activeElement?.classList.contains('cm-toolbar-input')), 10_000, 'the peer at its field').catch(() => {})
            await host.keyboard.press('Shift+Home')
            await typeKeys(host, `Bravo ${u}`)
        })()
        await joinBlind(peer, link, true)
        await waitFor(peer, async () => (await items(peer).count()) >= 2, 10_000, 'the tasks on the peer')
        await items(peer).nth(1).locator('input[type=checkbox]').click()
        await changing
        await idle(peer)
        await idle(host)
        await t.settled([host, peer], 15_000)
        await t.shots('pressed')
        for (const [side, page] of [['host', host], ['peer', peer]]) {
            const lines = (await markdownOf(page)).split('\n').filter((l) => l.includes(u))
            const paras = await items(page).evaluateAll((lis) => lis.map((li) => li.querySelectorAll(':scope > p, :scope > div > p').length))
            t.log(`${side}: ${JSON.stringify(lines)} paragraphs per task ${JSON.stringify(paras)}`)
            t.eq(lines.length, 2, `${side}: two tasks, each a line`)
            t.expect(paras.every((n) => n <= 1), `${side}: never two paragraphs in one task`)
            t.expect(!/\[x\]/.test(lines[0] ?? ''), `${side}: task A (not pressed) not ticked`)
        }
        t.eq((await markdownOf(peer)).split('\n').filter((l) => l.includes(u)), (await markdownOf(host)).split('\n').filter((l) => l.includes(u)), 'both sides the same')
    },
}

// ------------------------------------------------------------------------------
// Item 2: several concurrent shares per editor
// ------------------------------------------------------------------------------

/**
 * The item as the maintainer says it: peer A (`rightsA`) on sharing.md,
 * then test.md shared to peer B. Peer A keeps its note and its session;
 * each peer sees the host here or "elsewhere in the share"; the words of
 * each note never reach the other's peer (asserted from each peer's
 * side, after every step that could carry them); the host's reload
 * reopens both. `variant`: `asked` (both editors), `commenter-a` (peer A a
 * commenter, typing while the host is away), `reload-a` (peer A reloads
 * while the host is on test.md).
 */
const fnTwoShares = (variant) => ({
    name: `accept-fn-two-shares-${variant}`,
    tags: ['accept', 'accept-fn', 'item-2'],
    async run(t) {
        // `asked` reloads the host, so its host is the maintainer's: a page
        // whose demo seeds are written on the first load only (`t.host()`
        // writes them again on every load, test.md's included, which makes
        // a reloaded test.md another note). Its shots are named `page`.
        const host = variant === 'asked' ? await openPage(await t.newContext(), t.address('?ws'), { withText: true }) : await t.host()
        const allShots = async (name) => {
            await t.shots(name)
            if (variant === 'asked') await t.shot(host, `host-${name}`)
        }
        const hostKey = await hostKeyOf(host)
        const rightsA = variant === 'commenter-a' ? 'comment' : 'edit'
        const wordsA = []
        const wordsB = []
        /** From each peer's side: none of the other note's words. */
        const neverCrossed = async (when) => {
            await idle(peerA)
            await idle(peerB)
            const a = await wordsOf(peerA)
            const b = await wordsOf(peerB)
            for (const w of wordsB) t.expect(!a.includes(w), `${when}: peer A never shows test.md's “${w}”`)
            for (const w of wordsA) t.expect(!b.includes(w), `${when}: peer B never shows sharing.md's “${w}”`)
            t.expect(!a.includes('Link previews'), `${when}: peer A shows nothing of test.md`)
            t.expect(!b.includes('Sharing a note'), `${when}: peer B shows nothing of sharing.md`)
        }
        const peopleOf = async (page) => (await live(page))?.people?.map((p) => `${p.key === hostKey ? 'host' : p.key.slice(0, 6)}${p.away ? ' (away)' : ''}`)

        t.step(`the host shares sharing.md with peer A (${rightsA})`)
        const linkA = await shareNote(host, rightsA)
        await host.keyboard.press('Escape')
        const peerA = await t.peer()
        await joinByToolbar(peerA, linkA)
        await t.within(peerA, async () => (await live(peerA))?.ready && (await sees(peerA, hostKey)), 10_000, 'peer A live with the host')
        const a0 = ` alpha-one ${rnd()}`
        wordsA.push(a0.trim())
        await typeAt(host, lastParagraph(host), a0)
        await t.within(peerA, async () => (await textOf(peerA)).includes(a0.trim()), 5000, 'peer A shows the host’s first words')

        t.step('the host opens test.md and shares it with peer B')
        await openNote(host, 'test.md')
        const linkB = await shareNote(host, 'edit')
        await host.keyboard.press('Escape')
        const peerB = await t.side('peer-b')
        await joinByToolbar(peerB, linkB)
        await t.within(peerB, async () => (await live(peerB))?.ready && (await sees(peerB, hostKey)), 10_000, 'peer B live with the host')
        t.eq((await stateOf(host))?.share?.all?.length, 2, 'the host holds two shares')
        t.step('peer A keeps its note and its session; it sees the host elsewhere')
        t.expect((await textOf(peerA)).includes('Sharing a note') && (await textOf(peerA)).includes(a0.trim()), 'peer A still shows sharing.md with the host’s words')
        t.expect((await live(peerA))?.on, 'peer A still live')
        await t.within(peerA, () => sees(peerA, hostKey, true), 8000, 'peer A: the host away (not gone)')
        await t.within(peerA, async () => /elsewhere/.test((await statusOf(peerA)) ?? ''), 5000, 'peer A’s status says “elsewhere in the share”')
        t.log(`peer A status ${JSON.stringify(await statusOf(peerA))} people ${JSON.stringify(await peopleOf(peerA))}`)
        await t.within(peerB, async () => !/elsewhere/.test((await statusOf(peerB)) ?? ''), 5000, 'peer B’s status: the host here')

        const b1 = ` bravo-host ${rnd()}`
        const b2 = ` bravo-peer ${rnd()}`
        wordsB.push(b1.trim(), b2.trim())
        await typeAt(host, firstParagraph(host), b1)
        await t.within(peerB, async () => (await textOf(peerB)).includes(b1.trim()), 5000, 'peer B shows the host’s words')
        await typeAt(peerB, firstParagraph(peerB), b2)
        await t.within(host, async () => (await wordsOf(host)).includes(b2.trim()), 5000, 'the host shows peer B’s words')
        if (variant === 'commenter-a') {
            t.step('peer A suggests while the host is away')
            const a2 = ` alpha-suggested ${rnd()}`
            wordsA.push(a2.trim())
            await typeAt(peerA, lastParagraph(peerA), a2)
            await idle(peerA)
        }
        if (variant === 'reload-a') {
            t.step('peer A reloads while the host is on test.md')
            await peerA.reload({ waitUntil: 'domcontentloaded' })
            await ready(peerA, { withText: true })
            await t.within(peerA, async () => (await textOf(peerA)).includes('Sharing a note') && (await live(peerA))?.on, 15_000, 'peer A back on sharing.md, live')
            t.expect((await textOf(peerA)).includes(a0.trim()), 'peer A keeps the host’s words after its reload')
            const b3 = ` bravo-after-reload ${rnd()}`
            wordsB.push(b3.trim())
            await typeAt(host, firstParagraph(host), b3)
            await t.within(peerB, async () => (await textOf(peerB)).includes(b3.trim()), 5000, 'peer B shows the host’s words')
        }
        await t.settled([host, peerB])
        await neverCrossed('the host on test.md')
        await allShots('host-on-test')
        const detailA = await detailOf(peerA)
        t.log(`peer A's detail: ${JSON.stringify(detailA)}`)
        await t.shot(peerA, 'peer-a-detail')
        await peerA.keyboard.press('Escape')

        t.step('the host goes back to sharing.md: live there again')
        await openNote(host, 'sharing.md')
        await t.within(host, async () => (await live(host))?.ready && (await live(host))?.on, 8000, 'the host live on sharing.md')
        await t.within(peerA, () => sees(peerA, hostKey, false), 8000, 'peer A sees the host here')
        await t.within(peerA, async () => !/elsewhere/.test((await statusOf(peerA)) ?? ''), 5000, 'peer A’s status no longer “elsewhere”')
        await t.within(peerB, () => sees(peerB, hostKey, true), 8000, 'peer B sees the host away')
        await t.within(peerB, async () => /elsewhere/.test((await statusOf(peerB)) ?? ''), 5000, 'peer B’s status says “elsewhere in the share”')
        if (variant === 'commenter-a') await t.within(host, async () => (await wordsOf(host)).includes(wordsA[1]), 8000, 'the host shows peer A’s suggestion made meanwhile')
        const a3 = ` alpha-back ${rnd()}`
        wordsA.push(a3.trim())
        await typeAt(host, lastParagraph(host), a3)
        await t.within(peerA, async () => (await textOf(peerA)).includes(a3.trim()), 5000, 'peer A shows the host’s words again')
        if (variant !== 'commenter-a') {
            const a4 = ` alpha-peer ${rnd()}`
            wordsA.push(a4.trim())
            await typeAt(peerA, lastParagraph(peerA), a4)
            await t.within(host, async () => (await wordsOf(host)).includes(a4.trim()), 5000, 'the host shows peer A’s words')
        }
        await t.settled([host, peerA])
        await neverCrossed('the host back on sharing.md')
        t.expect(!(await wordsOf(host)).includes(wordsB[0]), 'the host’s sharing.md holds nothing of test.md')
        const detailH = await detailOf(host)
        t.log(`host's detail: ${JSON.stringify(detailH)}`)
        t.expect(/Also shared: test\.md/.test(detailH ?? ''), 'the host’s detail: “Also shared: test.md …”')
        await t.shot(host, 'host-detail')
        await host.keyboard.press('Escape')
        await allShots('host-back')

        if (variant !== 'asked') return
        t.step('the host reloads: both shares reopened')
        await host.reload({ waitUntil: 'domcontentloaded' })
        await ready(host, { withText: true })
        await t.within(host, async () => (await stateOf(host))?.share?.all?.length === 2, 15_000, 'two shares open again on the host')
        await t.within(host, async () => (await live(host))?.ready && (await textOf(host)).includes(a3.trim()), 15_000, 'the host live on sharing.md, the share’s copy')
        await t.within(peerA, () => sees(peerA, hostKey), 10_000, 'peer A sees the host here again')
        const a5 = ` alpha-reloaded ${rnd()}`
        wordsA.push(a5.trim())
        await typeAt(host, lastParagraph(host), a5)
        await t.within(peerA, async () => (await textOf(peerA)).includes(a5.trim()), 5000, 'peer A shows words typed after the reload')
        await openNote(host, 'test.md')
        await t.within(host, async () => (await live(host))?.on && (await live(host))?.ready, 10_000, 'the host live on test.md after its reload')
        t.log(`host test.md after reload has peer B's words: ${(await wordsOf(host)).includes(b2.trim())}`)
        t.expect((await wordsOf(host)).includes(b2.trim()), 'the host’s test.md is the share’s (peer B’s words in it)')
        await t.within(peerB, () => sees(peerB, hostKey), 10_000, 'peer B sees the host here again')
        const b4 = ` bravo-reloaded ${rnd()}`
        wordsB.push(b4.trim())
        await typeAt(host, firstParagraph(host), b4)
        await t.within(peerB, async () => (await textOf(peerB)).includes(b4.trim()), 5000, 'peer B shows words typed after the reload')
        // Where a person typed them: the end of the paragraph clicked (once
        // seen at the paragraph's start in Chromium).
        for (const [side, page] of [['host', host], ['peer B', peerB]]) {
            const para = (await markdownOf(page)).split('\n').find((l) => l.includes(b4.trim())) ?? ''
            t.expect(para.trimEnd().endsWith(b4.trim()), `${side}: the words typed after the reload at the paragraph's end (${JSON.stringify(para)})`)
        }
        await t.settled([host, peerB])
        await neverCrossed('after the host’s reload')
        await allShots('reloaded')
    },
})

/**
 * Neighbour: a joiner holding two links (sharing.md and test.md) while
 * peer B holds test.md only. What the joiner types in sharing.md never
 * reaches peer B; the host sees the joiner in the note it is on.
 */
const fnJoinerTwoLinks = {
    name: 'accept-fn-two-shares-joiner-two-links',
    // m4 finish, fix round 2: one cause fixed (a start for another note was
    // handed the start under way); still seen once in 10 runs after, under
    // load: the joiner on test.md, no session at all (`live.on` false, no
    // error said), share B current and synced. Not traced further. Its
    // `open` marker went in the m4 cleanup (3 of 3 runs in both browsers,
    // one worker); if the whole suite's load brings it back, it is that.
    tags: ['accept', 'accept-fn', 'item-2'],
    async run(t) {
        const host = await t.host()
        const linkA = await shareNote(host, 'edit')
        await host.keyboard.press('Escape')
        const joiner = await t.peer()
        await joinByToolbar(joiner, linkA)
        await t.within(joiner, async () => (await live(joiner))?.ready, 10_000, 'the joiner live on sharing.md')
        await openNote(host, 'test.md')
        const linkB = await shareNote(host, 'edit')
        await host.keyboard.press('Escape')
        const peerB = await t.side('peer-b')
        await joinByToolbar(peerB, linkB)
        if (!(await t.within(peerB, async () => (await live(peerB))?.ready, 10_000, 'peer B live on test.md'))) {
            const st = await stateOf(peerB)
            t.log(`peer B not live: file ${st?.file?.path} live ${JSON.stringify({ on: st?.live?.on, ready: st?.live?.ready, people: st?.live?.people })} share ${JSON.stringify(st?.share)?.slice(0, 300)} status ${JSON.stringify(await statusOf(peerB))} busy ${st?.busy}`)
        }
        t.step('the joiner pastes the second link')
        await joinByToolbar(joiner, linkB)
        await t.within(joiner, async () => (await textOf(joiner)).includes('Link previews') && (await live(joiner))?.ready, 10_000, 'the joiner live on test.md')
        { const st = await stateOf(joiner); t.log(`joiner after the second link: file ${st?.file?.path} text ${JSON.stringify((await textOf(joiner)).slice(0, 60))} live ${JSON.stringify({ on: st?.live?.on, ready: st?.live?.ready, people: st?.live?.people, away: st?.live?.away?.length })} share ${JSON.stringify(st?.share)} status ${JSON.stringify(await statusOf(joiner))} field ${JSON.stringify(st?.toolbar)}`) }
        t.eq((await stateOf(joiner))?.share?.all?.length, 2, 'the joiner holds two shares')
        const inB = ` joiner-in-b ${rnd()}`
        await typeAt(joiner, firstParagraph(joiner), inB)
        await t.within(peerB, async () => (await textOf(peerB)).includes(inB.trim()), 5000, 'peer B shows the joiner’s words in test.md')
        t.step('the joiner goes back to sharing.md by its link and types')
        await joinByToolbar(joiner, linkA)
        await t.within(joiner, async () => (await textOf(joiner)).includes('Sharing a note') && (await live(joiner))?.ready, 10_000, 'the joiner on sharing.md, live')
        const inA = ` joiner-in-a ${rnd()}`
        await typeAt(joiner, lastParagraph(joiner), inA)
        await idle(joiner)
        const hostB = ` host-in-b ${rnd()}`
        await typeAt(host, firstParagraph(host), hostB)
        await t.within(peerB, async () => (await textOf(peerB)).includes(hostB.trim()), 5000, 'peer B shows the host’s words')
        await t.settled([host, peerB])
        await idle(joiner)
        t.expect(!(await wordsOf(peerB)).includes(inA.trim()), 'peer B never shows the joiner’s sharing.md words')
        t.expect(!(await wordsOf(joiner)).includes(hostB.trim()), 'the joiner’s sharing.md never shows test.md’s new words')
        t.expect(!(await wordsOf(host)).includes(inA.trim()), 'the host’s test.md never shows them')
        await openNote(host, 'sharing.md')
        await t.within(host, async () => (await wordsOf(host)).includes(inA.trim()), 8000, 'the host back on sharing.md shows the joiner’s words')
        await t.shots('two-links')
    },
}

// ------------------------------------------------------------------------------
// Item 3: blind keys after Enter on a share link
// ------------------------------------------------------------------------------

/** `rights`: the link's; `then`: `none` (the item), `click` (the
 *  commenter then clicks into the note and types again), `enter` (the
 *  editor's blind keys hold an Enter: two paragraphs, once). */
const fnBlindKeys = (rights, then = 'none') => ({
    name: `accept-fn-blind-keys-${rights}${then === 'none' ? '' : `-${then}`}`,
    tags: ['accept', 'accept-fn', 'item-3'],
    async run(t) {
        const host = await t.host()
        const peer = await t.peer()
        const link = await shareNote(host, rights)
        await host.keyboard.press('Escape')
        const keys = `blind${rnd()}`
        const more = then === 'enter' ? `next${rnd()}` : ''
        t.step('the peer pastes the link, Enter, and types at once')
        await joinBlind(peer, link, false)
        await peer.keyboard.type(keys)
        if (then === 'enter') {
            await peer.keyboard.press('Enter')
            await peer.keyboard.type(more)
        }
        await waitFor(peer, async () => (await textOf(peer)).includes('Sharing a note'), 30_000, 'the joined note')
        await idle(peer)
        await t.settled([host, peer], 15_000)
        const state = await stateOf(peer)
        const field = await titleField(peer).inputValue()
        const peerN = count(await wordsOf(peer), keys)
        const hostN = count(await wordsOf(host), keys)
        t.log(`field ${JSON.stringify(field)} status ${JSON.stringify(state?.toolbar?.status)} focus ${await focusOf(peer)}; peer ${peerN}× host ${hostN}×`)
        await t.shots('blind')
        if (rights === 'edit') {
            t.eq(peerN, 1, 'the editor’s keys in its note once')
            t.eq(hostN, 1, 'on the host once')
            if (then === 'enter') {
                const md = await markdownOf(peer)
                t.log(`lines: ${JSON.stringify(md.split('\n').filter((l) => l.includes(keys) || l.includes(more)))}`)
                t.eq(count(md, more), 1, 'the keys after Enter once')
                t.expect(md.split('\n').some((l) => l.trim() === more), 'after Enter: a paragraph of their own')
                t.eq(count(await markdownOf(host), more), 1, 'on the host once')
            }
        } else {
            const saidInField = field.includes(keys) || /\S/.test(state?.toolbar?.status ?? '')
            t.expect(saidInField, 'the field says where the keys went (or holds them)')
            t.eq(peerN + hostN, 0, 'none in the note, silently or otherwise')
        }
        if (then === 'click') {
            t.step('the commenter clicks into the note and types')
            const words = ` suggested-after ${rnd()}`
            await typeAt(peer, lastParagraph(peer), words)
            await idle(peer)
            await t.within(host, async () => count(await wordsOf(host), words.trim()) === 1, 8000, 'the host shows the suggestion once')
            t.eq(count(await wordsOf(peer), words.trim()), 1, 'the commenter shows it once')
            await t.shots('clicked')
        }
    },
})

// ------------------------------------------------------------------------------
// Item 4: the preview target, and a peer typing a URL
// ------------------------------------------------------------------------------

/** The host alone types the fixture's URL on a line: its card shows. */
const fnPreviewCard = {
    name: 'accept-fn-preview-fixture-card',
    tags: ['accept', 'accept-fn', 'item-4'],
    async run(t) {
        const host = await t.host()
        const url = `${FIXTURE}card-${rnd()}`
        await afterList(host)
        await typeKeys(host, url)
        await host.keyboard.press('Enter')
        await idle(host)
        const card = await t.within(host, () => host.evaluate(() => [...document.querySelectorAll('.ezco-mde-body .ezco-mde-link-card')].map((c) => c.innerText).find((x) => x.trim()) ?? null), 8000, 'the card drawn')
        t.log(`card: ${JSON.stringify(card)}`)
        t.expect(/\S/.test(card ?? ''), 'the card has words (title or site)')
        await t.shot(host, 'card')
    },
}

/** A peer puts a URL on a line: `typed` (the item: a key at a time, each
 *  piece live on the host), `pasted` (one paste), `retyped` (typed, its
 *  last five keys taken back and others typed). The host asks for the
 *  final URL once, for no fragment. */
const fnPreviewPeer = (how) => ({
    name: `accept-fn-preview-peer-${how}`,
    tags: ['accept', 'accept-fn', 'item-4'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        await t.within(peer, async () => (await live(peer))?.ready, 10_000, 'the peer live')
        await t.settled([host, peer])
        const stem = `${FIXTURE}peer-${how}-${rnd()}`
        const url = how === 'retyped' ? `${stem}-final` : stem
        await afterList(peer)
        const typePieces = async (text, from = 0) => {
            for (let at = from; at < text.length; at += 6) {
                for (const key of text.slice(at, at + 6)) await peer.keyboard.press(key)
                const sofar = text.slice(0, at + 6)
                await waitFor(host, async () => (await wordsOf(host)).includes(sofar), 5000, `the host has ${sofar}`)
            }
        }
        if (how === 'pasted') {
            await pasteIntoNote(peer, url)
        } else if (how === 'typed') {
            await typePieces(url)
        } else {
            await typePieces(`${stem}-wrong`)
            for (let i = 0; i < 5; i++) await peer.keyboard.press('Backspace')
            await waitFor(host, async () => !(await wordsOf(host)).includes(`${stem}-wrong`), 5000, 'the host has the keys taken back')
            await typePieces(url, `${stem}-`.length)
        }
        await peer.keyboard.press('Enter')
        await idle(peer)
        await t.settled([host, peer])
        await t.within(host, async () => ((await stateOf(host))?.previewsAsked ?? []).includes(url), 6000, 'the host asks for the URL')
        await t.within(host, async () => (await host.locator('.ezco-mde-body .ezco-mde-link-card').count()) > 0, 8000, 'the host draws the card')
        await t.within(peer, async () => (await peer.locator('.ezco-mde-body .ezco-mde-link-card').count()) > 0, 8000, 'the peer draws the card')
        const asked = ((await stateOf(host))?.previewsAsked ?? []).filter((u) => u.startsWith('http') && (url.startsWith(u) || u.startsWith(stem.slice(0, 20))))
        t.log(`host asked ${JSON.stringify(asked)}`)
        t.eq(asked, [url], 'the host asked for the final URL once, no fragment')
        await t.shots('card')
    },
})

scenarios.push(
    fnSelectionAtJoin('dblclick'), fnSelectionAtJoin('comment'), fnSelectionAtJoin('keys'), fnSelectionAtJoin('keys-settled'), fnTwin,
    fnTwoShares('asked'), fnTwoShares('commenter-a'), fnTwoShares('reload-a'), fnJoinerTwoLinks,
    fnBlindKeys('comment'), fnBlindKeys('edit'), fnBlindKeys('comment', 'click'), fnBlindKeys('read'), fnBlindKeys('edit', 'enter'),
    fnPreviewCard, fnPreviewPeer('typed'), fnPreviewPeer('pasted'), fnPreviewPeer('retyped'),
)
