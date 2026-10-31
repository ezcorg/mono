// ==============================================================================
// A share, joined and edited from two browsers
// ==============================================================================
//
// The maintainer's setup: the host's browser on the demo's vault (`?ws`), a
// second browser on an empty one (`?join&ws`), the share link pasted into
// its title bar, both typing. Each step is shot from both sides; each
// assertion is what the person should see, whether or not the editor does
// it today (docs/agent-2026-10-26/m3-harness.md says which fail and why).

import { caretPositionOf, caretsOf, drawnCaretPositionsOf, idle, joinByToolbar, ready, sentence, sharedPair, stateOf, statusOf, suggestedTextOf, suggestionBarsOf, textOf, titleBarOf, typeAt, waitFor } from './lib.mjs'

/** The note's last paragraph with text (the sharing note's third step),
 *  where a person adds a sentence; the empty one the editor keeps after a
 *  list is not it. */
const lastParagraph = (page) => page.locator('.ezco-mde-body p').filter({ hasText: /\S/ }).last()

/** The note's first line of prose, where a person clicks to start. */
const heading = (page) => page.locator('.ezco-mde-body h1').first()

const trimmed = (text) => text.replace(/\s+/g, ' ').trim()

export const scenarios = [
    {
        name: 'share-join',
        tags: ['live', 'share'],
        async run(t) {
            const { host, peer } = await sharedPair(t, 'edit')

            t.step('the peer shows the host’s note')
            const same = await t.within(peer, async () => trimmed(await textOf(peer)) === trimmed(await textOf(host)), 10_000, 'the peer’s note to be the host’s')
            if (!same) t.log(`host: ${trimmed(await textOf(host)).slice(0, 120)}\npeer: ${trimmed(await textOf(peer)).slice(0, 120)}`)

            t.step('the title bar after the join')
            // The prompt put away once the note is open, as the host's
            // dropdown is once a file opens.
            await t.within(peer, async () => !(await titleBarOf(peer)).rows.length, 5000, 'the peer’s title bar dropdown ("Joining…") to close once the note is open')
            t.log(`peer title bar: ${JSON.stringify(await titleBarOf(peer))}`)

            t.step('both say live')
            await t.within(host, async () => /\blive\b/.test((await statusOf(host)) ?? ''), 15_000, 'the host’s status to say live')
            await t.within(peer, async () => /\blive\b/.test((await statusOf(peer)) ?? ''), 15_000, 'the peer’s status to say live')
            t.log(`host status: ${await statusOf(host)}`)
            t.log(`peer status: ${await statusOf(peer)}`)
            await t.shots('live')

            t.step('each one’s caret on the other side')
            // Each clicks into the note, as a person does before typing.
            await heading(host).click()
            await heading(peer).click()
            // Each one's own caret is where it clicked.
            const inHeading = (page) => page.evaluate(() => window.editor.state.selection.$head.parent.type.name === 'heading')
            await t.within(host, () => inHeading(host), 2000, 'the host’s caret in the heading it clicked')
            await t.within(peer, () => inHeading(peer), 2000, 'the peer’s caret in the heading it clicked')
            await t.within(host, async () => (await caretsOf(host)).some((c) => c.visible), 8000, 'the peer’s caret to show on the host')
            await t.within(peer, async () => (await caretsOf(peer)).some((c) => c.visible), 8000, 'the host’s caret to show on the peer')
            t.log(`carets on the host: ${JSON.stringify(await caretsOf(host))}`)
            t.log(`carets on the peer: ${JSON.stringify(await caretsOf(peer))}`)
            // Drawn where the other's caret is (the two notes are the same
            // document, so the same position).
            await t.within(host, async () => (await drawnCaretPositionsOf(host)).includes(await caretPositionOf(peer)), 5000, 'the peer’s caret drawn on the host where the peer’s caret is')
            await t.within(peer, async () => (await drawnCaretPositionsOf(peer)).includes(await caretPositionOf(host)), 5000, 'the host’s caret drawn on the peer where the host’s caret is')
            await t.shots('carets')

            t.step('the title bar names the note on both sides')
            // With the focus in the note, each title bar names the open
            // file, the peer's as the host's.
            const hostBar = await titleBarOf(host)
            const peerBar = await titleBarOf(peer)
            t.eq(hostBar.field, 'sharing.md', 'the host’s title bar names the note')
            t.eq(peerBar.field, 'sharing.md', 'the peer’s title bar names the joined note')
            await t.shots('title-bars')
        },
    },
    {
        name: 'type-both-ways',
        tags: ['live'],
        async run(t) {
            const { host, peer } = await sharedPair(t, 'edit')
            await t.within(peer, async () => /\blive\b/.test((await statusOf(peer)) ?? ''), 15_000, 'the peer’s status to say live')

            t.step('the peer types at the end of a paragraph')
            const theirs = sentence('Peer')
            await typeAt(peer, lastParagraph(peer), theirs)
            t.expect((await textOf(peer)).includes(theirs.trim()), 'the peer sees what it typed')
            await t.shot(peer, 'typed')
            await t.within(host, async () => (await textOf(host)).includes(theirs.trim()), 3000, 'the host to show the peer’s sentence')
            await t.within(host, async () => (await drawnCaretPositionsOf(host)).includes(await caretPositionOf(peer)), 3000, 'the peer’s caret drawn on the host at the end of what it typed')
            await t.shots('host-sees-peer')

            t.step('the host types')
            const mine = sentence('Host')
            await typeAt(host, lastParagraph(host), mine)
            t.expect((await textOf(host)).includes(mine.trim()), 'the host sees what it typed')
            await t.shot(host, 'typed')
            await t.within(peer, async () => (await textOf(peer)).includes(mine.trim()), 3000, 'the peer to show the host’s sentence')
            await t.within(peer, async () => (await drawnCaretPositionsOf(peer)).includes(await caretPositionOf(host)), 3000, 'the host’s caret drawn on the peer at the end of what it typed')
            await t.shots('peer-sees-host')

            t.step('both notes alike')
            await t.within(host, async () => trimmed(await textOf(host)) === trimmed(await textOf(peer)), 5000, 'the two notes to be the same text')
        },
    },
    {
        name: 'suggest',
        tags: ['live', 'suggest'],
        async run(t) {
            const { host, peer } = await sharedPair(t, 'comment')
            await t.within(peer, async () => /\blive\b/.test((await statusOf(peer)) ?? ''), 15_000, 'the peer’s status to say live')

            t.step('the peer types: a suggestion')
            const theirs = sentence('Peer')
            await typeAt(peer, lastParagraph(peer), theirs)
            t.expect((await textOf(peer)).includes(theirs.trim()), 'the peer sees what it typed')
            await t.shot(peer, 'typed')

            t.step('the host sees the suggestion bar')
            const bars = await t.within(host, async () => {
                const found = await suggestionBarsOf(host)
                return found.length ? found : null
            }, 6000, 'a suggestion bar on the host')
            t.log(`bars on the host: ${JSON.stringify(bars)}`)
            // The person waits for the whole sentence before deciding.
            await t.within(host, async () => (await suggestedTextOf(host)).replace(/\s+/g, ' ').includes(theirs.trim()), 6000, 'the host to show the peer’s whole sentence as suggested')
            t.log(`suggested on the host: ${JSON.stringify(await suggestedTextOf(host))}`)
            t.log(`bars on the host now: ${JSON.stringify(await suggestionBarsOf(host))}`)
            await t.shots('suggested')

            t.step('the host accepts')
            const accept = host.locator('.ezco-mde-suggestion-controls .is-accept').first()
            if (t.expect(await accept.count(), 'an Accept button on the host')) {
                await accept.click()
                await t.within(host, async () => !(await suggestionBarsOf(host)).length, 5000, 'the bar to go once accepted')
                t.expect((await textOf(host)).includes(theirs.trim()), 'the host keeps the accepted sentence')
                await t.shot(host, 'accepted')

                await t.within(host, async () => (await drawnCaretPositionsOf(host)).includes(await caretPositionOf(peer)), 3000, 'the peer’s caret still drawn on the host where the peer’s caret is')

                t.step('the peer sees it settled')
                await t.within(peer, async () => (await textOf(peer)).includes(theirs.trim()) && !(await suggestedTextOf(peer)).includes(theirs.trim()), 6000, 'the peer’s sentence settled (no longer a suggestion)')
                await t.shots('settled')
            }
        },
    },
    // ------------------------------------------------------------------
    // Final acceptance pass (2026-10-31): the neighbours of items 1 and 10
    // that the earlier passes did not try.
    // ------------------------------------------------------------------
    {
        // Item 1's neighbour: the peer, joined and live, pastes the same
        // link into the title bar again (a person unsure the first one
        // took), then reloads its page. The join must settle again each
        // time: one host, one caret each way, no "Joining…" left, live on
        // both sides without any action.
        name: 'final-join-again-then-reload',
        open: 'final pass 2026-10-31: a ?join page reloaded comes back empty (the joined share is not kept)',
        tags: ['live', 'share', 'item-1', 'final'],
        async run(t) {
            const { host, peer, link } = await sharedPair(t, 'edit')
            const settledJoin = async (what) => {
                await t.within(peer, async () => (await titleBarOf(peer)).field === 'sharing.md', 8000, `${what}: the peer’s field names the note`)
                await t.within(peer, async () => !(await titleBarOf(peer)).rows.length, 5000, `${what}: the peer’s dropdown closed (no “Joining…”)`)
                await t.within(peer, async () => (await stateOf(peer))?.live?.ready, 10_000, `${what}: the peer live without any action`)
                await t.within(host, async () => (await stateOf(host))?.live?.people.filter((p) => !p.away).length === 1, 10_000, `${what}: the host sees exactly one person here`)
                await t.within(host, async () => (await caretsOf(host)).filter((c) => c.visible).length === 1, 8000, `${what}: one peer caret on the host`)
                await t.within(peer, async () => (await caretsOf(peer)).filter((c) => c.visible).length === 1, 8000, `${what}: one host caret on the peer`)
                await t.within(peer, async () => trimmed(await textOf(peer)) === trimmed(await textOf(host)), 8000, `${what}: the peer’s note is the host’s`)
                t.log(`${what}: host live ${JSON.stringify((await stateOf(host))?.live?.people)}; carets host ${JSON.stringify(await caretsOf(host))} peer ${JSON.stringify(await caretsOf(peer))}; peer bar ${JSON.stringify(await titleBarOf(peer))}`)
            }
            t.step('the first join settles')
            await settledJoin('first join')
            await t.shots('joined-once')

            t.step('the peer pastes the same link again')
            const how = await joinByToolbar(peer, link)
            t.log(`second paste by ${how}`)
            await idle(peer)
            await settledJoin('second paste')
            await t.shots('joined-twice')

            t.step('the peer types: the host shows it once')
            const words = sentence('Peer')
            await typeAt(peer, lastParagraph(peer), words)
            await t.within(host, async () => (await textOf(host)).includes(words.trim()), 5000, 'the host shows the peer’s words')
            await t.settled([host, peer])
            t.eq((await textOf(host)).split(words.trim()).length - 1, 1, 'the words once on the host')
            t.eq((await textOf(peer)).split(words.trim()).length - 1, 1, 'the words once on the peer')
            await t.shots('typed')

            t.step('the peer reloads its page')
            await peer.reload({ waitUntil: 'domcontentloaded' })
            await ready(peer)
            const back = await t.within(peer, async () => (await textOf(peer)).includes(words.trim()), 15_000, 'the peer’s page shows the shared note again after a reload')
            t.log(`after the reload: peer field ${JSON.stringify(await titleBarOf(peer))}, live ${JSON.stringify((await stateOf(peer))?.live)}`)
            if (back) await settledJoin('after the reload')
            await t.shots('reloaded')
        },
    },
    {
        // Item 10's neighbour: the indicators at a narrow window and in the
        // dark theme, both sides of a live share: outside the field, inside
        // the title bar, clear of the theme switch, the field still usable.
        name: 'final-indicators-narrow-dark',
        tags: ['live', 'share', 'item-10', 'final'],
        async run(t) {
            const { host, peer } = await sharedPair(t, 'edit')
            await t.within(peer, async () => (await stateOf(peer))?.live?.ready, 10_000, 'the peer live')
            const place = (page) => page.evaluate(() => {
                const r = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width } }
                const bar = document.querySelector('.mac-titlebar')
                const field = bar.querySelector('.cm-toolbar-input-container') ?? bar.querySelector('.cm-toolbar-input')
                const shown = [...bar.querySelectorAll('.ezco-mde-live-status, .ezco-mde-save-dot')].filter((e) => !e.hidden && e.getBoundingClientRect().width > 0)
                return { bar: r(bar), field: r(field), toggle: r(bar.querySelector('.theme-toggle')), indicators: shown.map((e) => ({ cls: e.className.split(' ')[0], box: r(e), inField: !!field?.contains(e) })), overflow: bar.scrollWidth > bar.clientWidth + 1 }
            })
            const overlaps = (a, b) => a && b && a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top
            for (const width of [1000, 720]) {
                t.step(`dark, ${width} px wide`)
                for (const [side, page] of [['host', host], ['peer', peer]]) {
                    await page.setViewportSize({ width, height: 760 })
                    if (width === 1000) await page.locator('.theme-toggle button[aria-label="Dark"]').click()
                    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
                    const p = await place(page)
                    t.log(`${side} ${width}: ${JSON.stringify(p)}`)
                    t.expect(p.indicators.some((i) => i.cls === 'ezco-mde-live-status'), `${side} ${width}: the presence shown`)
                    t.expect(p.indicators.some((i) => i.cls === 'ezco-mde-save-dot'), `${side} ${width}: the save dot shown`)
                    t.expect(p.indicators.every((i) => !i.inField && !overlaps(i.box, p.field)), `${side} ${width}: no indicator over the field`)
                    t.expect(p.indicators.every((i) => !overlaps(i.box, p.toggle)), `${side} ${width}: no indicator over the theme switch`)
                    t.expect(p.indicators.every((i) => i.box.top >= p.bar.top && i.box.bottom <= p.bar.bottom && i.box.right <= p.bar.right), `${side} ${width}: the indicators inside the title bar`)
                    t.expect(p.field && p.field.width >= 160, `${side} ${width}: the field still wide enough to type in (${p.field?.width})`)
                    t.expect(!p.overflow, `${side} ${width}: the title bar does not overflow`)
                }
                await t.shots(`dark-${width}`)
            }
        },
    },
    {
        // Item 1's neighbour with the maintainer's own setup: the peer is a
        // browser with a vault of its own (`?ws`, not the empty `?join`
        // page), joins by the title bar, then reloads: the share comes back
        // live by itself, as the host's does.
        name: 'final-join-own-vault-then-reload',
        open: 'final pass 2026-10-31: the joined note is written over the peer’s own same-named file; the share is not reopened after a reload',
        tags: ['live', 'share', 'item-1', 'final'],
        async run(t) {
            const host = await t.host()
            const peer = await t.side('peer', '?ws')
            const { shareNote } = await import('./lib.mjs')
            const link = await shareNote(host, 'edit')
            await host.keyboard.press('Escape')
            t.step('the peer (its own vault) pastes the link')
            const words = sentence('Host')
            await typeAt(host, lastParagraph(host), words)
            await joinByToolbar(peer, link)
            await t.within(peer, async () => (await textOf(peer)).includes(words.trim()), 10_000, 'the peer shows the host’s note (its words)')
            await t.within(peer, async () => (await stateOf(peer))?.live?.ready, 10_000, 'the peer live without any action')
            await t.within(host, async () => (await caretsOf(host)).some((c) => c.visible), 8000, 'the peer’s caret on the host')
            await t.within(peer, async () => (await caretsOf(peer)).some((c) => c.visible), 8000, 'the host’s caret on the peer')
            t.log(`peer field ${JSON.stringify(await titleBarOf(peer))} file ${JSON.stringify((await stateOf(peer))?.file)}`)
            // The peer's vault has a sharing.md of its own (the demo's seed):
            // the joined note must not be written over it.
            await idle(peer)
            const ownFile = await peer.evaluate(() => window.editor.storage.persistence.options.fs.readFile('sharing.md').then(String).catch(() => null))
            t.log(`the peer's own sharing.md has the host's words: ${ownFile?.includes(words.trim())}; paths ${JSON.stringify(await peer.evaluate(() => window.editor.storage.persistence.options.filepath))}`)
            t.expect(!ownFile?.includes(words.trim()), 'the peer’s own sharing.md not overwritten by the joined note')
            await t.shots('joined')
            t.step('the peer reloads')
            await peer.reload({ waitUntil: 'domcontentloaded' })
            await ready(peer)
            t.log(`after reload: field ${JSON.stringify(await titleBarOf(peer))} file ${JSON.stringify((await stateOf(peer))?.file)} share ${JSON.stringify((await stateOf(peer))?.share)} live ${JSON.stringify((await stateOf(peer))?.live?.ready)}`)
            await t.within(peer, async () => (await textOf(peer)).includes(words.trim()), 15_000, 'the peer’s page shows the shared note again after a reload')
            await t.within(peer, async () => (await stateOf(peer))?.live?.ready, 10_000, 'live again after the reload, by itself')
            await t.within(host, async () => (await caretsOf(host)).filter((c) => c.visible).length === 1, 8000, 'one peer caret on the host after the reload')
            await t.shots('reloaded')
        },
    },
]
