// ==============================================================================
// A share, joined and edited from two browsers
// ==============================================================================
//
// The maintainer's setup: the host's browser on the demo's vault (`?ws`), a
// second browser on an empty one (`?join&ws`), the share link pasted into
// its title bar, both typing. Each step is shot from both sides; each
// assertion is what the person should see, whether or not the editor does
// it today (docs/agent-2026-10-26/m3-harness.md says which fail and why).

import { caretPositionOf, caretsOf, drawnCaretPositionsOf, sentence, sharedPair, statusOf, suggestedTextOf, suggestionBarsOf, textOf, titleBarOf, typeAt } from './lib.mjs'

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
            const accept = host.locator('.ezco-mde-suggestion-bar .ezco-mde-suggestion-button.is-accept').first()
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
]
