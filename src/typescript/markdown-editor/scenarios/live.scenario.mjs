// SPDX-License-Identifier: AGPL-3.0-only
// ==============================================================================
// A share, joined and edited from two browsers
// ==============================================================================
//
// The maintainer's setup: the host's browser on the demo's vault (`?ws`), a
// second browser on an empty one (`?join&ws`), the share link pasted into
// its title bar, both typing. Each step is shot from both sides; each
// assertion is what the person should see, whether or not the editor does
// it today (docs/agent-2026-10-26/m3-harness.md says which fail and why).

import { caretPositionOf, caretsOf, drawnCaretPositionsOf, idle, joinByToolbar, markdownOf, ready, runCommand, sentence, sharedPair, stateOf, statusOf, suggestedTextOf, suggestionBarsOf, textOf, titleBarOf, typeAt, typeKeys, waitFor } from './lib.mjs'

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
                    // (No save dot: removed in mission 5.)
                    t.expect(!p.indicators.some((i) => i.cls === 'ezco-mde-save-dot'), `${side} ${width}: no save dot`)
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
        tags: ['live', 'share', 'item-1', 'final'],
        async run(t) {
            const host = await t.host()
            const peer = await t.side('peer', '?ws')
            // The peer's own words in its own sharing.md, saved, before it
            // joins: they must still be in its vault afterwards.
            t.step('the peer writes in its own sharing.md')
            const own = sentence('Own')
            await typeAt(peer, lastParagraph(peer), own)
            await idle(peer)
            const ownBefore = await peer.evaluate(() => window.editor.storage.share.options.vault.fs.readFile('sharing.md').then(String).catch(() => null))
            t.expect(ownBefore?.includes(own.trim()), 'the peer’s own words saved in its own sharing.md')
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
            const ownFile = await peer.evaluate(() => window.editor.storage.share.options.vault.fs.readFile('sharing.md').then(String).catch(() => null))
            const openFs = await peer.evaluate(() => ({ isVault: window.editor.storage.persistence.options.fs === window.editor.storage.share.options.vault.fs, isShare: window.editor.storage.persistence.options.fs === window.editor.storage.share.state?.share.store }))
            t.log(`the peer's own sharing.md has the host's words: ${ownFile?.includes(words.trim())}; the note open from ${JSON.stringify(openFs)}; path ${JSON.stringify(await peer.evaluate(() => window.editor.storage.persistence.options.filepath))}`)
            t.expect(!ownFile?.includes(words.trim()), 'the peer’s own sharing.md not overwritten by the joined note')
            t.expect(ownFile?.includes(own.trim()), 'the peer’s own words still in its own sharing.md')
            // The joined note is the share's copy, in the share's own store
            // (the demo's `share-<device>-<share id>`), not the vault's file
            // of the same name.
            t.expect(openFs.isShare && !openFs.isVault, 'the joined note opened from the share’s store, not the peer’s vault')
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
    // ------------------------------------------------------------------
    // The final-fixes critic: the consequences of a joined share kept
    // across a reload and of Clear vault ending a share, for the bytes on
    // each side.
    // ------------------------------------------------------------------
    {
        // A peer with a vault of its own, joined, reloads and types: its
        // own sharing.md keeps its own words only (neither the host's nor
        // what it typed into the share after the reload), and the host
        // never sees the peer's own file.
        name: 'critic-rejoin-own-vault-untouched',
        tags: ['live', 'share', 'item-1', 'final', 'critic'],
        async run(t) {
            const host = await t.host()
            const peer = await t.side('peer', '?ws')
            const vaultFile = () => peer.evaluate(() => window.editor.storage.share.options.vault.fs.readFile('sharing.md').then(String).catch(() => null))
            t.step('the peer writes in its own sharing.md, the host shares')
            const own = sentence('Own')
            await typeAt(peer, lastParagraph(peer), own)
            await idle(peer)
            t.expect((await vaultFile())?.includes(own.trim()), 'the peer’s own words saved in its own sharing.md')
            const { shareNote } = await import('./lib.mjs')
            const link = await shareNote(host, 'edit')
            await host.keyboard.press('Escape')
            const hostWords = sentence('Host')
            await typeAt(host, lastParagraph(host), hostWords)
            await joinByToolbar(peer, link)
            await t.within(peer, async () => (await stateOf(peer))?.live?.ready, 10_000, 'the peer live')
            t.step('the peer reloads, rejoins, and types')
            await peer.reload({ waitUntil: 'domcontentloaded' })
            await ready(peer)
            await t.within(peer, async () => (await stateOf(peer))?.live?.ready && (await textOf(peer)).includes(hostWords.trim()), 15_000, 'the peer live on the shared note again')
            const after = sentence('Rejoined')
            await typeAt(peer, lastParagraph(peer), after)
            await t.within(host, async () => (await textOf(host)).includes(after.trim()), 8000, 'the host shows what the peer typed after the reload')
            await t.settled([host, peer])
            const mine = await vaultFile()
            t.log(`the peer's own sharing.md: ${JSON.stringify(mine?.slice(-200))}`)
            // (Its own words are not asserted after the reload: the demo writes
            // its seeds afresh on every load, scenarios/README.md.)
            t.expect(!mine?.includes(hostWords.trim()), 'the host’s words not in the peer’s own sharing.md')
            t.expect(!mine?.includes(after.trim()), 'what the peer typed in the share not in its own sharing.md')
            t.expect(!(await markdownOf(host)).includes(own.trim()), 'the peer’s own words never reach the host')
            await t.shots('rejoined-typed')
        },
    },
    {
        // The peer leaves live editing ("Stop editing live"), then reloads:
        // what it chose holds; it is not live again (sending its caret and
        // presence) without asking.
        name: 'critic-rejoin-after-stop-live',
        tags: ['live', 'share', 'item-1', 'final', 'critic'],
        async run(t) {
            const { host, peer } = await sharedPair(t, 'edit')
            await t.within(peer, async () => (await stateOf(peer))?.live?.ready, 10_000, 'the peer live')
            t.step('the peer stops editing live')
            // Once the join's hold is over: keys typed in the title bar while
            // it lasts are kept for the note (SESSION.md, the critic's note).
            await idle(peer)
            await runCommand(peer, 'Stop editing live')
            await idle(peer)
            t.log(`after the command: bar ${JSON.stringify(await titleBarOf(peer))} live ${JSON.stringify((await stateOf(peer))?.live?.on)} status ${JSON.stringify((await stateOf(peer))?.status)}`)
            await t.shots('stopped')
            await t.within(peer, async () => !(await stateOf(peer))?.live?.on, 5000, 'the peer not live')
            await t.within(host, async () => !(await stateOf(host))?.live?.people.some((p) => !p.away), 8000, 'the host sees no one here')
            t.step('the peer reloads')
            await peer.reload({ waitUntil: 'domcontentloaded' })
            await ready(peer)
            await waitFor(peer, async () => (await stateOf(peer))?.share && !(await stateOf(peer)).share.joining && (await textOf(peer)).trim().length > 0, 15_000, 'the share open again').catch((e) => t.log(e.message))
            await idle(peer)
            const s = await stateOf(peer)
            t.log(`after the reload: share ${JSON.stringify(s?.share)} live ${JSON.stringify(s?.live && { on: s.live.on, ready: s.live.ready })}; host people ${JSON.stringify((await stateOf(host))?.live?.people)}`)
            t.expect(!s?.live?.on, 'the peer, which stopped editing live, is not live again after its reload')
            // Joined still (its choice was live editing, not the share).
            t.expect(!!s?.share, 'the peer has the share open again after its reload')
            t.expect((await textOf(peer)).trim().length > 0, 'the shared note shown again')
            // (The host may try the rejoined holder's live channel a moment,
            // counted as here unheard, `seen: null`: SESSION.md.)
            await t.within(host, async () => !(await stateOf(host))?.live?.people.some((p) => !p.away), 8000, 'the host shows no one here after the peer’s reload')
            await t.shots('reloaded')
        },
    },
    {
        // The host clears its vault with the peer joined and live: the
        // peer is told (the host is gone from its people at once), and its
        // reload does not show the host as with it.
        name: 'critic-host-clears-with-peer-joined',
        tags: ['live', 'share', 'final', 'critic'],
        async run(t) {
            const { host, peer } = await sharedPair(t, 'edit')
            await t.within(peer, async () => (await stateOf(peer))?.live?.people.some((p) => !p.away), 10_000, 'the peer sees the host')
            t.step('the host clears its vault')
            await clearVault(host)
            await t.within(host, async () => (await titleBarOf(host)).rows.some((r) => r.startsWith('Cleared the vault')), 30_000, 'Cleared the vault said')
            t.log(`host after: ${JSON.stringify({ share: (await stateOf(host))?.share, live: (await stateOf(host))?.live?.on })}`)
            await t.within(peer, async () => !(await stateOf(peer))?.live?.people.some((p) => !p.away), 8000, 'the peer told: the host is gone from its people')
            t.log(`peer after the clear: status ${JSON.stringify((await stateOf(peer))?.status)} people ${JSON.stringify((await stateOf(peer))?.live?.people)}`)
            await t.shots('cleared')
            t.step('the peer reloads')
            await peer.reload({ waitUntil: 'domcontentloaded' })
            await ready(peer)
            await waitFor(peer, async () => !(await stateOf(peer))?.share?.joining && !(await titleBarOf(peer)).field?.startsWith('Joining'), 20_000, 'the rejoin over').catch((e) => t.log(e.message))
            await idle(peer).catch((e) => t.log(e.message))
            const s = await stateOf(peer)
            t.log(`peer after its reload: share ${JSON.stringify(s?.share)} live ${JSON.stringify(s?.live && { on: s.live.on, ready: s.live.ready, people: s.live.people })} status ${JSON.stringify(s?.status)} toolbar ${JSON.stringify(s?.toolbar)}`)
            t.expect(!s?.live?.people.some((p) => !p.away), 'no host shown with the peer after its reload')
            t.eq((await stateOf(host))?.share ?? null, null, 'the host has no share')
            await t.shots('reloaded')
        },
    },
    {
        // The peer (a vault of its own) joined, runs Clear vault: what it
        // says is what it did, to the peer's own vault; nothing of the
        // host's note is deleted.
        name: 'critic-joiner-clears-vault',
        tags: ['live', 'share', 'final', 'critic'],
        async run(t) {
            const host = await t.host()
            const peer = await t.side('peer', '?ws')
            const own = sentence('Own')
            await typeAt(peer, lastParagraph(peer), own)
            await idle(peer)
            const { shareNote } = await import('./lib.mjs')
            const link = await shareNote(host, 'edit')
            await host.keyboard.press('Escape')
            const hostText = trimmed(await textOf(host))
            await joinByToolbar(peer, link)
            await t.within(peer, async () => (await stateOf(peer))?.live?.ready, 10_000, 'the peer live')
            t.step('the peer clears its vault')
            await clearVault(peer)
            const line = await waitFor(peer, async () => (await titleBarOf(peer)).rows.find((r) => r.startsWith('Cleared the vault') || r.startsWith('The vault is empty')), 30_000, 'the clear said').catch(() => null)
            const vaultFiles = await peer.evaluate(() => window.editor.storage.share.options.vault.fs.readDir('').then((l) => l.length).catch(() => -1))
            const ownFile = await peer.evaluate(() => window.editor.storage.share.options.vault.fs.readFile('sharing.md').then(String).catch(() => null))
            const openFs = await peer.evaluate(() => ({ isVault: window.editor.storage.persistence.options.fs === window.editor.storage.share.options.vault.fs }))
            t.log(`peer said ${JSON.stringify(line)}; its vault holds ${vaultFiles} entries; own sharing.md ${ownFile === null ? 'gone' : 'there'}; editor fs is the vault: ${openFs.isVault}`)
            if (line?.startsWith('Cleared the vault')) t.expect(ownFile === null, '"Cleared the vault" on the peer: its own vault is cleared (what the command says)')
            t.expect(line?.startsWith('Cleared the vault'), 'the peer told its vault was cleared')
            t.expect(openFs.isVault, 'the peer’s editor back on its own (now empty) vault, not on the share’s copy')
            t.eq((await stateOf(peer))?.share ?? null, null, 'the peer left the share first')
            await idle(host)
            t.eq(trimmed(await textOf(host)), hostText, 'the host’s note untouched by the peer’s clear')
            t.expect(await host.evaluate(() => window.editor.storage.persistence.options.fs.exists('sharing.md')), 'the host’s sharing.md still in its vault')
            await t.shots('cleared')
        },
    },
]

// The final-fixes round 2: "Leave share" (Commands), since a joined share
// now comes back on reload.
for (const side of ['join', 'ws']) {
    scenarios.push({
        name: `final-leave-share-${side}`,
        tags: ['live', 'share', 'final', 'final-fixes'],
        async run(t) {
            const host = await t.host()
            const peer = side === 'join' ? await t.peer() : await t.side('peer', '?ws')
            const { shareNote } = await import('./lib.mjs')
            const link = await shareNote(host, 'edit')
            await host.keyboard.press('Escape')
            await joinByToolbar(peer, link)
            await t.within(peer, async () => (await stateOf(peer))?.live?.ready, 10_000, 'the peer live')
            await t.within(host, async () => (await stateOf(host))?.live?.people.some((p) => !p.away), 10_000, 'the host sees the peer')
            t.step('the peer leaves the share (Commands)')
            await idle(peer)
            await runCommand(peer, 'Leave share')
            await t.within(peer, async () => !(await stateOf(peer))?.share, 8000, 'the peer has no share')
            await idle(peer)
            const s = await stateOf(peer)
            t.log(`peer after leaving: file ${JSON.stringify(s?.file.path)} live ${JSON.stringify(s?.live?.on)} field ${JSON.stringify((await titleBarOf(peer)).field)}`)
            t.expect(!s?.live?.on, 'the peer not live')
            const onVault = await peer.evaluate(() => window.editor.storage.persistence.options.fs === window.editor.storage.share.options.vault.fs)
            t.expect(onVault, 'the peer back on its own files')
            if (side === 'join') t.eq(s?.file.path ?? null, null, 'a ?join page left empty (its vault is)')
            else t.eq(s?.file.path, 'sharing.md', 'the peer on its own sharing.md again')
            await t.within(host, async () => !(await stateOf(host))?.live?.people.some((p) => !p.away), 8000, 'the host shows no one here')
            await t.shots('left')
            t.step('the peer reloads: no rejoin')
            await peer.reload({ waitUntil: 'domcontentloaded' })
            await ready(peer)
            await idle(peer)
            t.eq((await stateOf(peer))?.share ?? null, null, 'no share after the reload')
            t.log(`host people after the peer's reload: ${JSON.stringify((await stateOf(host))?.live?.people)}`)
            // (Waited on: see critic-rejoin-after-stop-live, SESSION.md.)
            await t.within(host, async () => !(await stateOf(host))?.live?.people.some((p) => !p.away), 8000, 'the host still shows no one')
            t.log(`host people then: ${JSON.stringify((await stateOf(host))?.live?.people)}`)
            t.step('the old link pasted again joins again')
            await joinByToolbar(peer, link)
            await t.within(peer, async () => (await stateOf(peer))?.live?.ready, 10_000, 'the peer live again')
            await t.within(host, async () => (await stateOf(host))?.live?.people.some((p) => !p.away), 10_000, 'the host sees the peer again')
            await t.shots('rejoined')
        },
    })
}

// The final-fixes round 3: a note the share does not take, asked for by
// name in the joiner's title bar (the search, then Enter on what it offers).
scenarios.push({
    name: 'final2-ungranted-by-title-bar',
    tags: ['live', 'share', 'final2', 'final-fixes'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        await t.within(peer, async () => (await stateOf(peer))?.live?.ready, 10_000, 'the peer live')
        await idle(peer)
        const readme = await host.evaluate(() => window.editor.storage.persistence.options.fs.readFile('README.md').then(String).catch(() => ''))
        t.step('the peer types README.md in the title bar, Enter')
        await peer.locator('.mac-titlebar .cm-toolbar-input').first().click()
        await peer.keyboard.press('Control+KeyA')
        await typeKeys(peer, 'README.md')
        await waitFor(peer, async () => (await stateOf(peer))?.toolbar?.answered === 'README.md', 5000, 'the search answered')
        const rows = (await titleBarOf(peer)).rows
        t.log(`rows: ${JSON.stringify(rows)}`)
        // The search is the share's: nothing names the host's README.md to
        // open; what Enter offers is to make a note of that name in the
        // share (a contributor's "Create new file", peer-files).
        t.expect(!rows.some((r) => /README\.md/.test(r) && !/Create new file|Save as|Rename to/.test(r)), 'no row opening a README.md the share does not hold')
        t.expect((rows[0] ?? '').includes('Create new file'), 'Enter would make a new note in the share')
        await peer.keyboard.press('Enter')
        await idle(peer)
        const s = await stateOf(peer)
        t.log(`after Enter: file ${JSON.stringify(s?.file.path)} bar ${JSON.stringify(s?.toolbar)}`)
        t.expect(!readme || !(await textOf(peer)).includes(readme.split('\n').find((l) => l.trim().length > 30)?.replace(/[#*`[\]]/g, '').trim().slice(0, 30) ?? '\u0000'), 'nothing of the host’s README.md on the peer')
        await t.settled([host, peer])
        t.eq(await host.evaluate(() => window.editor.storage.persistence.options.fs.readFile('README.md').then(String).catch(() => '')), readme, 'the host’s README.md untouched')
        await t.shots('refused')
    },
})

/** Clear vault from the title bar, confirmed with Enter. */
async function clearVault(page) {
    await idle(page)
    await page.keyboard.press('Escape')
    await page.locator('.mac-titlebar .cm-toolbar-input').first().click()
    await page.keyboard.press('Control+KeyA')
    await typeKeys(page, '>Clear vault')
    await waitFor(page, async () => (await titleBarOf(page)).rows.some((r) => r.includes('Clear vault')), 10_000, 'the row "Clear vault"').catch(async (e) => { throw new Error(`${e.message}; the bar: ${JSON.stringify(await titleBarOf(page))}`) })
    await page.keyboard.press('Enter')
    await waitFor(page, async () => (await titleBarOf(page)).rows.some((r) => r.includes('Nothing brings them back')), 5000, 'the confirmation')
    await page.keyboard.press('Enter')
}

// ------------------------------------------------------------------------------
// Final re-pass (2026-10-31, tip dae61cc5): trying to break the fixes of
// the final pass (a rejoin after a reload, Leave share, Stop editing live
// kept across a reload).
// ------------------------------------------------------------------------------

/** Both sides live on the shared note, one person here each way, and a
 *  caret each way at once. */
async function bothLive(t, host, peer, what) {
    await t.within(peer, async () => (await stateOf(peer))?.live?.ready, 10_000, `${what}: the peer live`)
    await t.within(host, async () => (await stateOf(host))?.live?.people.filter((p) => !p.away).length === 1, 10_000, `${what}: the host sees exactly one person here`)
    await t.within(peer, async () => (await stateOf(peer))?.live?.people.filter((p) => !p.away).length === 1, 10_000, `${what}: the peer sees exactly one person here`)
    await t.within(host, async () => (await caretsOf(host)).filter((c) => c.visible).length === 1, 8000, `${what}: one peer caret on the host`)
    await t.within(peer, async () => (await caretsOf(peer)).filter((c) => c.visible).length === 1, 8000, `${what}: one host caret on the peer`)
    t.log(`${what}: host people ${JSON.stringify((await stateOf(host))?.live?.people)} peer people ${JSON.stringify((await stateOf(peer))?.live?.people)}`)
}

/** Each side types a fresh sentence at the note's end; each shows the
 *  other's, once. */
async function typeBothWays(t, host, peer, what) {
    const theirs = sentence('Peer')
    await typeAt(peer, lastParagraph(peer), theirs)
    await t.within(host, async () => (await textOf(host)).includes(theirs.trim()), 8000, `${what}: the host shows the peer’s words`)
    const mine = sentence('Host')
    await typeAt(host, lastParagraph(host), mine)
    await t.within(peer, async () => (await textOf(peer)).includes(mine.trim()), 8000, `${what}: the peer shows the host’s words`)
    await t.settled([host, peer])
    for (const [side, page] of [['host', host], ['peer', peer]]) {
        const text = await textOf(page)
        t.log(`${what}: the ${side}’s note ends ${JSON.stringify(text.slice(-160))}`)
        t.eq(text.split(theirs.trim()).length - 1, 1, `${what}: the peer’s words once on the ${side}`)
        t.eq(text.split(mine.trim()).length - 1, 1, `${what}: the host’s words once on the ${side}`)
    }
    return { theirs, mine }
}

/** The palette's rows for `query`, as shown. */
async function paletteRowsFor(page, query) {
    const { openPalette, typeKeys: keys, answered } = await import('./lib.mjs')
    await openPalette(page)
    await keys(page, query)
    await answered(page).catch(() => {})
    const rows = await page.evaluate(() => [...document.querySelectorAll('.cm-search-result-label')].filter((r) => r.getBoundingClientRect().height > 0).map((r) => r.textContent?.trim() ?? ''))
    await page.keyboard.press('Escape')
    return rows
}

scenarios.push(
    {
        // Leave share, reload, paste the link again: live both ways, and a
        // second reload rejoins by itself (the rejoined share is kept as the
        // first was), one person and one caret each way throughout.
        name: 'final2-leave-reload-rejoin-type',
        tags: ['live', 'share', 'item-1', 'final2'],
        async run(t) {
            const { host, peer, link } = await sharedPair(t, 'edit')
            await bothLive(t, host, peer, 'joined')
            t.step('the peer leaves the share, reloads')
            await idle(peer)
            await runCommand(peer, 'Leave share')
            await t.within(peer, async () => !(await stateOf(peer))?.share, 8000, 'the peer has no share')
            await idle(peer)
            await peer.reload({ waitUntil: 'domcontentloaded' })
            await ready(peer)
            await idle(peer)
            t.eq((await stateOf(peer))?.share ?? null, null, 'no share after the reload')
            t.expect(!(await textOf(peer)).includes('Sharing'), 'the left note not shown after the reload')
            await t.shots('left-reloaded')
            t.step('the peer pastes the link again')
            await joinByToolbar(peer, link)
            await t.within(peer, async () => (await titleBarOf(peer)).field === 'sharing.md' && !(await titleBarOf(peer)).rows.length, 8000, 'the join settled (field names the note, no dropdown)')
            await bothLive(t, host, peer, 'rejoined by the link')
            const typed = await typeBothWays(t, host, peer, 'rejoined by the link')
            await t.shots('rejoined-typed')
            t.step('the peer reloads again: joined again by itself')
            await peer.reload({ waitUntil: 'domcontentloaded' })
            await ready(peer)
            await t.within(peer, async () => (await textOf(peer)).includes(typed.mine.trim()), 15_000, 'the shared note back after the second reload')
            await bothLive(t, host, peer, 'after the second reload')
            await typeBothWays(t, host, peer, 'after the second reload')
            await t.shots('reloaded-again')
        },
    },
    {
        // Stop editing live, reload (not live: kept), then the person starts
        // live editing again from the palette: live both ways, and a reload
        // after that is live again (the new choice kept).
        name: 'final2-stop-live-reload-start-again',
        tags: ['live', 'share', 'item-1', 'final2'],
        async run(t) {
            const { host, peer } = await sharedPair(t, 'edit')
            await bothLive(t, host, peer, 'joined')
            t.step('the peer stops editing live, reloads')
            await idle(peer)
            await runCommand(peer, 'Stop editing live')
            await t.within(peer, async () => !(await stateOf(peer))?.live?.on, 5000, 'the peer not live')
            await peer.reload({ waitUntil: 'domcontentloaded' })
            await ready(peer)
            await waitFor(peer, async () => (await stateOf(peer))?.share && !(await stateOf(peer)).share.joining && (await textOf(peer)).trim().length > 0, 15_000, 'the share open again').catch((e) => t.log(e.message))
            await idle(peer)
            t.expect(!(await stateOf(peer))?.live?.on, 'not live after the reload (the choice kept)')
            await t.within(host, async () => !(await stateOf(host))?.live?.people.some((p) => !p.away), 8000, 'the host shows no one here')
            await t.within(host, async () => (await caretsOf(host)).filter((c) => c.visible).length === 0, 5000, 'no peer caret on the host')
            await t.shots('stopped-reloaded')
            t.step('the host types while the peer is not live')
            const quiet = sentence('Host')
            await typeAt(host, lastParagraph(host), quiet)
            await idle(host)
            await idle(peer)
            t.log(`the non-live peer has the host’s words: ${(await textOf(peer)).includes(quiet.trim())}; peer status ${JSON.stringify((await stateOf(peer))?.status)}`)
            t.step('the peer starts editing live again (Commands)')
            const rows = await paletteRowsFor(peer, 'live')
            t.log(`the palette for "live": ${JSON.stringify(rows)}`)
            const start = rows.find((r) => /live/i.test(r) && !/^Stop/i.test(r) && !/Leave/i.test(r))
            t.expect(!!start, `a command to edit live again is offered (${JSON.stringify(rows)})`)
            if (!start) return
            await runCommand(peer, start)
            await bothLive(t, host, peer, 'live again')
            await t.within(peer, async () => (await textOf(peer)).includes(quiet.trim()), 8000, 'the peer shows what the host typed while it was not live')
            await typeBothWays(t, host, peer, 'live again')
            await t.shots('live-again')
            t.step('the peer reloads: live by itself')
            await peer.reload({ waitUntil: 'domcontentloaded' })
            await ready(peer)
            await bothLive(t, host, peer, 'after the reload')
            await t.shots('live-again-reloaded')
        },
    },
    {
        // A peer with a vault of its own types in the share, leaves it, and
        // presses Ctrl+Z in its own sharing.md: the undo history of the
        // share's note must not be replayed into the person's own file.
        name: 'final2-leave-share-then-undo',
        tags: ['live', 'share', 'item-1', 'final2'],
        async run(t) {
            const host = await t.host()
            const peer = await t.side('peer', '?ws')
            const vaultFile = () => peer.evaluate(() => window.editor.storage.share.options.vault.fs.readFile('sharing.md').then(String).catch(() => null))
            const own = sentence('Own')
            await typeAt(peer, lastParagraph(peer), own)
            await idle(peer)
            const { shareNote } = await import('./lib.mjs')
            const link = await shareNote(host, 'edit')
            await host.keyboard.press('Escape')
            await joinByToolbar(peer, link)
            await bothLive(t, host, peer, 'joined')
            t.step('the peer types in the share, then leaves')
            const inShare = sentence('Shared')
            await typeAt(peer, lastParagraph(peer), inShare)
            await t.within(host, async () => (await textOf(host)).includes(inShare.trim()), 8000, 'the host shows the peer’s words')
            await t.settled([host, peer])
            const hostBefore = trimmed(await textOf(host))
            await runCommand(peer, 'Leave share')
            await t.within(peer, async () => !(await stateOf(peer))?.share, 8000, 'the peer has no share')
            await idle(peer)
            t.eq((await stateOf(peer))?.file.path, 'sharing.md', 'back on its own sharing.md')
            t.expect((await textOf(peer)).includes(own.trim()), 'its own words shown')
            t.step('Ctrl+Z in its own note, five times')
            await typeAt(peer, lastParagraph(peer), '')
            for (let i = 0; i < 5; i++) {
                await peer.keyboard.press('Control+KeyZ')
                await drawnOf(peer)
            }
            await idle(peer)
            const shown = await textOf(peer)
            const file = await vaultFile()
            t.log(`after undo: shown has share words ${shown.includes(inShare.trim())}; file has share words ${file?.includes(inShare.trim())}`)
            t.expect(!shown.includes(inShare.trim()), 'the share’s words not brought into the own note by undo')
            t.expect(!file?.includes(inShare.trim()), 'nor written into its own sharing.md')
            await idle(host)
            t.eq(trimmed(await textOf(host)), hostBefore, 'the host’s note untouched by the peer’s undo')
            await t.shots('undone')
        },
    },
)

async function drawnOf(page) {
    const { drawn } = await import('./lib.mjs')
    await drawn(page)
}

scenarios.push({
    // A `?join` page (an empty vault of its own) runs Clear vault while
    // joined: what it says is what it did, to its own vault; the host's
    // note and vault are untouched.
    name: 'final2-join-page-clears-vault',
    tags: ['live', 'share', 'final2'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        await bothLive(t, host, peer, 'joined')
        const hostBefore = trimmed(await textOf(host))
        t.step('the peer runs Clear vault')
        await idle(peer)
        await peer.keyboard.press('Escape')
        await peer.locator('.mac-titlebar .cm-toolbar-input').first().click()
        await peer.keyboard.press('Control+KeyA')
        await typeKeys(peer, '>Clear vault')
        await waitFor(peer, async () => (await titleBarOf(peer)).rows.some((r) => r.includes('Clear vault')), 10_000, 'the row "Clear vault"')
        await peer.keyboard.press('Enter')
        const first = await waitFor(peer, async () => (await titleBarOf(peer)).rows.find((r) => /Nothing brings them back|Cleared the vault|empty/i.test(r)), 10_000, 'an answer').catch(() => null)
        t.log(`the peer is told: ${JSON.stringify(first)}`)
        if (first?.includes('Nothing brings them back')) await peer.keyboard.press('Enter')
        const said = await waitFor(peer, async () => (await titleBarOf(peer)).rows.find((r) => /Cleared the vault|empty/i.test(r)), 30_000, 'the clear said').catch(() => null)
        t.log(`then: ${JSON.stringify(said)}; share ${JSON.stringify((await stateOf(peer))?.share)} live ${(await stateOf(peer))?.live?.on} file ${JSON.stringify((await stateOf(peer))?.file.path)}`)
        t.expect(!!said, 'the peer told what Clear vault did')
        if (/empty already/i.test(said ?? '')) {
            // Its own vault is empty (a `?join` page): nothing to clear, and
            // what it says is so; the share is left as it was (README: Clear
            // vault leaves the share first only when it clears).
            await idle(peer)
            t.expect(/share stays open/.test(said ?? ''), 'it says the share stays open')
            t.expect((await stateOf(peer))?.share && (await stateOf(peer))?.live?.ready, 'the share still open and live on the peer')
            t.expect((await textOf(peer)).includes('Sharing a note'), 'the shared note still shown')
            await t.within(host, async () => (await stateOf(host))?.live?.people.some((p) => !p.away), 8000, 'the host still sees the peer')
        } else {
            t.eq((await stateOf(peer))?.share ?? null, null, 'the peer left the share')
            t.expect(!(await textOf(peer)).includes('Sharing a note'), 'the shared note no longer shown on the peer')
            await t.within(host, async () => !(await stateOf(host))?.live?.people.some((p) => !p.away), 8000, 'the host sees the peer gone')
        }
        await idle(host)
        t.eq(trimmed(await textOf(host)), hostBefore, 'the host’s note untouched')
        t.expect(await host.evaluate(() => window.editor.storage.persistence.options.fs.exists('sharing.md')), 'the host’s sharing.md still in its vault')
        await t.shots('cleared')
    },
})

scenarios.push({
    // Item 1 with the editor's own windows (not `?timing=fast`), as the
    // maintainer runs it: the join settles, both live, a caret each way at
    // once; the peer reloads and is back, live, with one caret each way.
    name: 'final2-join-and-rejoin-real-timing',
    tags: ['live', 'share', 'item-1', 'final2'],
    timing: 'real',
    timeout: 180_000,
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        await t.within(peer, async () => (await titleBarOf(peer)).field === 'sharing.md' && !(await titleBarOf(peer)).rows.length, 8000, 'the join settled (field names the note, no “Joining…”)')
        await bothLive(t, host, peer, 'joined')
        await typeBothWays(t, host, peer, 'joined')
        await t.shots('joined')
        t.step('the peer reloads')
        await peer.reload({ waitUntil: 'domcontentloaded' })
        await ready(peer)
        await bothLive(t, host, peer, 'after the reload')
        await typeBothWays(t, host, peer, 'after the reload')
        await t.shots('reloaded')
    },
})

// ------------------------------------------------------------------------------
// The final-fixes round-3 critic: the joiner's refusals at the boundary
// ------------------------------------------------------------------------------

/** The host's vault: its files (paths) and README.md's text. */
const hostVault = (host) =>
    host.evaluate(async () => {
        const fs = window.editor.storage.share?.options?.vault?.fs ?? window.editor.storage.persistence.options.fs
        const files = []
        const walk = async (dir) => {
            for (const name of await fs.readDir(dir).catch(() => [])) {
                const entry = Array.isArray(name) ? name[0] : name
                const full = dir ? `${dir}/${entry}` : entry
                if (entry.startsWith('.')) continue
                // [name, FileType]: 2 is a directory.
                if (Array.isArray(name) && name[1] === 2) await walk(full)
                else files.push(full)
            }
        }
        await walk('')
        return { files: files.sort(), readme: await fs.readFile('README.md').then(String).catch(() => ''), sharing: await fs.readFile('sharing.md').then(String).catch(() => '') }
    })

/** In the title bar: `name` typed, then the row starting with `row` taken. */
async function titleBarRow(page, name, row) {
    await page.locator('.mac-titlebar .cm-toolbar-input').first().click()
    await page.keyboard.press('Control+KeyA')
    await typeKeys(page, name)
    await waitFor(page, async () => (await stateOf(page))?.toolbar?.answered === name, 5000, 'the search answered')
    const rows = (await titleBarOf(page)).rows
    const at = rows.findIndex((r) => r.includes(row))
    if (at < 0) return rows
    // By the keyboard: ↓ to the row, Enter.
    for (let i = 0; i < at; i++) await page.keyboard.press('ArrowDown')
    const before = await page.evaluate(() => ({ active: document.activeElement?.className, selected: document.querySelector('.cm-search-results .selected, .cm-search-results [aria-selected="true"]')?.textContent }))
    await page.keyboard.press('Enter')
    return [...rows, `before Enter: ${JSON.stringify(before)}`]
}

for (const how of ['create', 'rename']) {
    scenarios.push({
        // A contributor's note of a name the host's vault holds, unshared
        // (README.md): made in the share (Create new file, then typed in)
        // or the shared note renamed to it. Nothing reaches the host's
        // README.md, and the host keeps its sharing.md.
        name: `critic3-joiner-${how}-host-name`,
        tags: ['live', 'share', 'final2', 'critic'],
        async run(t) {
            const { host, peer } = await sharedPair(t, 'edit')
            await t.within(peer, async () => (await stateOf(peer))?.live?.ready, 10_000, 'the peer live')
            await idle(peer)
            const before = await hostVault(host)
            t.step(`the peer: README.md, ${how === 'create' ? 'Create new file' : 'Rename to'}`)
            const rows = await titleBarRow(peer, 'README.md', how === 'create' ? 'Create new file' : 'Rename to')
            t.log(`rows: ${JSON.stringify(rows)}`)
            await idle(peer)
            const words = sentence('Peer')
            if (how === 'create') {
                await peer.locator('.ezco-mde-body').first().click()
                await typeKeys(peer, words)
            } else await typeAt(peer, lastParagraph(peer), words)
            await idle(peer)
            await t.settled([host, peer]).catch((e) => t.log(e.message))
            await idle(host)
            const after = await hostVault(host)
            const s = await stateOf(peer)
            t.log(`peer: file ${JSON.stringify(s?.file.path)} bar ${JSON.stringify(s?.toolbar)}; host files added ${JSON.stringify(after.files.filter((f) => !before.files.includes(f)))} removed ${JSON.stringify(before.files.filter((f) => !after.files.includes(f)))}; host bars ${JSON.stringify(await suggestionBarsOf(host))}; host note path ${JSON.stringify((await stateOf(host))?.file.path)}`)
            t.eq(after.readme, before.readme, 'the host’s README.md untouched')
            t.expect(!after.readme.includes(words.trim()), 'the peer’s words not in the host’s README.md')
            t.expect(after.files.includes('sharing.md'), 'the host keeps its sharing.md')
            t.expect(before.files.every((f) => after.files.includes(f)), 'no file of the host’s gone')
            await t.shots(how)
        },
    })
}

scenarios.push({
    // Wikilinks the host wrote to README by other spellings, and to a
    // hidden note: each click on the joiner opens nothing of the host's,
    // makes nothing on the host, and says why.
    name: 'critic3-joiner-wikilink-spellings',
    tags: ['live', 'share', 'final2', 'critic'],
    async run(t) {
        const host = await t.host()
        const targets = ['readme', './README', '../README', 'docs/../README', 'README.MD', '.hidden/plan', '.settings/evil', 'docs/.hidden/plan']
        t.step('the host writes the wikilinks, then shares')
        await typeAt(host, lastParagraph(host), ' ')
        for (const target of targets) {
            await typeKeys(host, ` [[${target}`)
            await host.keyboard.press('Escape')
            await typeKeys(host, ']] ')
        }
        await idle(host)
        t.log(`host's line: ${JSON.stringify((await markdownOf(host)).split('\n').filter((l) => l.includes('[[')).join(' / '))}`)
        const before = await hostVault(host)
        const { peer } = await sharedPair(t, 'edit')
        await t.within(peer, async () => (await stateOf(peer))?.live?.ready, 10_000, 'the peer live')
        await idle(peer)
        const links = peer.locator('.ezco-mde-body [class*=wikilink]')
        const n = await links.count()
        t.log(`the peer shows ${n} wikilinks`)
        const readmeLines = before.readme.split('\n').map((l) => l.trim()).filter((l) => l.length > 30).slice(0, 5)
        for (let i = 0; i < n; i++) {
            const label = await links.nth(i).textContent()
            t.step(`the peer clicks [[${label}]]`)
            await links.nth(i).click()
            await idle(peer)
            const told = await waitFor(peer, async () => (await stateOf(peer))?.toolbar?.status ?? null, 3000, 'a status').catch(() => null)
            const s = await stateOf(peer)
            t.log(`[[${label}]]: told ${JSON.stringify(told)}`)
            t.expect(/not shared with you/.test(told ?? ''), `[[${label}]]: the peer told it is not shared`)
            t.log(`[[${label}]]: file ${JSON.stringify(s?.file.path)} status ${JSON.stringify(s?.toolbar?.status)}`)
            const text = await textOf(peer)
            t.expect(!readmeLines.some((l) => text.includes(l.replace(/[#*`[\]]/g, '').slice(0, 30))), `[[${label}]]: nothing of the host’s README.md on the peer`)
            if (!s?.file.path?.endsWith('sharing.md')) {
                t.log(`[[${label}]] opened ${s?.file.path} on the peer, editable ${await peer.evaluate(() => window.editor.isEditable)}`)
                const hidden = sentence('Hidden')
                await peer.locator('.ezco-mde-body').first().click()
                await typeKeys(peer, hidden)
                await idle(peer)
                await t.settled([host, peer]).catch((e) => t.log(e.message))
                const onHost = await host.evaluate((p) => window.editor.storage.persistence.options.fs.readFile(p).then(String).catch(() => null), s.file.path)
                t.log(`the host's ${s.file.path}: ${JSON.stringify(onHost)}`)
                t.expect(onHost === null || !onHost.includes(hidden.trim()), `what the peer typed in ${s.file.path} not on the host`)
                t.expect(false, `[[${label}]]: a note the share does not hold opened on the joiner (a hidden path)`)
                await t.shots(`opened-${i}`)
                await titleBarRow(peer, 'sharing.md', 'sharing.md')
                await idle(peer)
            }
        }
        await t.settled([host, peer]).catch((e) => t.log(e.message))
        const after = await hostVault(host)
        t.log(`host files added ${JSON.stringify(after.files.filter((f) => !before.files.includes(f)))}`)
        t.eq(after.files, before.files, 'no file made on the host by the clicks')
        t.eq(after.readme, before.readme, 'the host’s README.md untouched')
    },
})

for (const timing of ['real', 'fast']) for (const rights of ['comment', 'edit']) {
    scenarios.push({
        // With the editor's own windows (real timing): the joiner goes to the
        // title bar at once and types; the field keeps it (not the link, not
        // the note); then the joiner types in the note and the host has it.
        name: `critic3-join-${timing}-title-bar-${rights}`,
        tags: ['live', 'share', 'final2', 'critic'],
        timing,
        async run(t) {
            const u = Math.random().toString(36).slice(2, 6)
            const { host, peer, link } = await sharedPair(t, rights)
            const field = peer.locator('.mac-titlebar .cm-toolbar-input').first()
            t.step('the peer types in the title bar at once')
            t.log(`held at the press: ${(await stateOf(peer))?.file.loading}`)
            await field.click()
            await peer.keyboard.press('Control+KeyA')
            await typeKeys(peer, `q${u}`)
            await idle(peer)
            const value = await field.inputValue()
            t.log(`field ${JSON.stringify(value)}; note starts ${JSON.stringify((await textOf(peer)).slice(0, 40))}`)
            t.eq(value, `q${u}`, 'the field holds what was typed (not the link)')
            t.expect(!value.includes(link.slice(0, 20)), 'the link not back in the field')
            t.expect(!(await textOf(peer)).includes(`q${u}`), 'nothing typed in the field reached the note')
            t.step('Escape, then the peer types in the note')
            await peer.keyboard.press('Escape')
            const words = sentence('Peer')
            await typeAt(peer, lastParagraph(peer), words)
            // A commenter's words are a suggestion on the host.
            await t.within(host, async () => (await textOf(host)).includes(words.trim()) || (await suggestedTextOf(host)).includes(words.trim()), 10_000, 'the host shows the peer’s words')
            t.expect(!(await textOf(host)).includes(`q${u}`), 'the field’s text never reached the host')
            await t.shots('typed')
        },
    })
}

scenarios.push({
    // A contributor's "Create new file" of a name nobody has: the round's
    // note says it stays allowed (peer-files): the new note opens on the
    // joiner, takes its words, and reaches the host as a proposal.
    name: 'critic3-joiner-create-new-name',
    tags: ['live', 'share', 'final2', 'critic'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        await t.within(peer, async () => (await stateOf(peer))?.live?.ready, 10_000, 'the peer live')
        await idle(peer)
        const name = `peer-${Math.random().toString(36).slice(2, 6)}.md`
        t.step(`the peer: ${name}, Create new file`)
        const rows = await titleBarRow(peer, name, 'Create new file')
        t.log(`rows: ${JSON.stringify(rows)}`)
        await idle(peer)
        const told = await waitFor(peer, async () => (await stateOf(peer))?.toolbar?.status ?? null, 2000, 'a status').catch(() => null)
        const s = await stateOf(peer)
        t.log(`peer: file ${JSON.stringify(s?.file.path)} told ${JSON.stringify(told)} bar ${JSON.stringify(s?.toolbar)}`)
        t.eq(s?.file.path, name, 'the new note open on the joiner')
        await t.shots('created')
    },
})
