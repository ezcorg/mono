// SPDX-License-Identifier: AGPL-3.0-only
// ==============================================================================
// The grant boundary of a live share (5b), and the join settling (1)
// ==============================================================================
//
// The maintainer's two reports (docs/agent-2026-10-26/m3-live-boundary.md),
// in two browsers: the host on `?ws`, the peer on `?join&ws`.
//
// - `join-settles`: the peer pastes the link and presses Enter; nobody
//   touches anything after. The join settles (the field names the note,
//   no "Joining…"), both are live, each one's caret is drawn on the other
//   side at once.
// - `grant-boundary`: the host shares "Can comment", the peer suggests, the
//   host opens its device settings file and types there, opens `test.md`
//   and types a line and an `/embed`, comes back. At every step: the
//   peer's note as it was, no caret either way while the host is away, the
//   host's text in no envelope of the peer's; back, live again by itself
//   with the suggestion, carets both ways.

import { typeKeys, caretsOf, fileOpen, idle, openFile, sentence, sharedPair, slashEmbed, stateOf, statusOf, suggestionBarsOf, textOf, titleBarOf, typeAt, waitFor } from './lib.mjs'

const trimmed = (text) => text.replace(/\s+/g, ' ').trim()
const liveOf = (page) => page.evaluate(() => !!window.editor.storage.liveSession?.live)
const fileOf = (page) => page.evaluate(() => window.editor.storage.persistence.options.filepath ?? null)
const lastParagraph = (page) => page.locator('.ezco-mde-body p').filter({ hasText: /\S/ }).last()

/** Every envelope the page's live session receives from a peer, recorded
 *  (reading: a listener on its ports, which acts on nothing). */
const recordEnvelopes = (page) =>
    page.evaluate(() => {
        window.__envelopes = []
        const hooked = new WeakSet()
        const hook = () => {
            for (const port of window.editor.storage.liveSession?.session?.peers() ?? []) {
                if (hooked.has(port)) continue
                hooked.add(port)
                port.addEventListener('message', (event) => {
                    const data = event.data ?? {}
                    window.__envelopes.push({ t: String(data.t), doc: String(data.doc), body: JSON.stringify(data, (k, v) => (v instanceof Uint8Array ? Array.from(v, (b) => String.fromCharCode(b)).join('') : v)) })
                })
            }
        }
        hook()
        setInterval(hook, 50)
    })
const envelopesOf = (page) => page.evaluate(() => window.__envelopes ?? [])

export const scenarios = [
    {
        // The review's hole H1: a fence in the shared note naming a file the
        // share does not take (`example.ts`, the demo vault's): the host sees
        // the file in it, the peer an empty fence, and none of its text is
        // in the peer's note or in any envelope it receives.
        name: 'fence-outside-share',
        tags: ['live', 'share', 'boundary'],
        async run(t) {
            const host = await t.host()
            t.step('the host writes a fence naming example.ts into its note')
            await typeAt(host, lastParagraph(host), '')
            await host.keyboard.press('Enter')
            await typeKeys(host, '```example.ts')
            await host.keyboard.press('Enter')
            await t.within(host, () => host.evaluate(() => [...document.querySelectorAll('.ezco-mde-body .cm-content')].some((el) => el.textContent.includes('interface Note'))), 8000, 'the host’s fence to show example.ts')
            await t.shot(host, 'fence')
            const { peer } = await sharedPair(t, 'edit')
            await t.within(peer, () => liveOf(peer), 10_000, 'the peer live')
            await recordEnvelopes(peer)
            t.step('the peer types; both sides live a while')
            const peerLine = sentence('Peer')
            await typeAt(peer, lastParagraph(peer), peerLine)
            // The peer's words on the host before it types (else the two
            // sentences interleave in the paragraph both type at the end of).
            await t.within(host, async () => (await textOf(host)).includes(peerLine.trim()), 5000, 'the peer’s line on the host')
            await t.settled([host, peer])
            // And the host, so the peer hears changes from it too.
            const hostLine = sentence('Host')
            await typeAt(host, lastParagraph(host), hostLine)
            await t.within(peer, async () => (await textOf(peer)).includes(hostLine.trim()), 5000, 'the host’s line on the peer')
            const got = await envelopesOf(peer)
            t.expect(got.length > 0, 'the peer heard its live connection')
            t.expect(!got.some((e) => e.body.includes('interface Note')), 'example.ts’s text in no envelope')
            t.expect(!(await textOf(peer)).includes('interface Note'), 'example.ts’s text not in the peer’s note')
            t.expect(!(await textOf(host)).includes('interface Note'), 'nor in the host’s note (only its block shows it)')
            t.expect(await host.evaluate(() => [...document.querySelectorAll('.ezco-mde-body .cm-content')].some((el) => el.textContent.includes('interface Note'))), 'the host’s block still shows the file')
            await t.shots('live')
        },
    },
    {
        name: 'join-settles',
        tags: ['live', 'share', 'boundary'],
        async run(t) {
            const { host, peer } = await sharedPair(t, 'edit')

            t.step('the join settles, nobody touching anything')
            await t.within(peer, async () => (await titleBarOf(peer)).field === 'sharing.md', 5000, 'the peer’s field to name the joined note')
            await t.within(peer, async () => !(await titleBarOf(peer)).rows.some((row) => /Joining/.test(row)), 5000, '“Joining…” gone once the note is open')
            await t.within(peer, () => liveOf(peer), 8000, 'the peer live without “Edit live”')
            t.expect(await liveOf(host), 'the host live since the link was made')
            await t.within(peer, () => peer.evaluate(() => document.activeElement === window.editor.view.dom && window.editor.view.editable), 4000, 'the peer’s note editable and focused')

            t.step('each one’s caret on the other side, no click since')
            await t.within(host, async () => (await caretsOf(host)).some((c) => c.visible), 5000, 'the peer’s caret drawn on the host')
            await t.within(peer, async () => (await caretsOf(peer)).some((c) => c.visible), 5000, 'the host’s caret drawn on the peer')
            t.log(`carets: host ${JSON.stringify(await caretsOf(host))} peer ${JSON.stringify(await caretsOf(peer))}`)
            await t.shots('settled')
        },
    },
    {
        name: 'grant-boundary',
        tags: ['live', 'share', 'boundary'],
        async run(t) {
            const { host, peer } = await sharedPair(t, 'comment')
            await t.within(peer, () => liveOf(peer), 10_000, 'the peer live')
            await recordEnvelopes(peer)

            t.step('the peer suggests')
            const suggestion = sentence('Peer')
            await typeAt(peer, lastParagraph(peer), suggestion)
            await t.within(host, async () => (await suggestionBarsOf(host)).length > 0, 6000, 'the host to show the peer’s suggestion')
            await t.shots('suggested')
            const peersNote = trimmed(await textOf(peer))
            const away = []
            // The peer has been told the host left the note (`away`: the
            // live channel is ordered, so whatever the host sent before it
            // has arrived), and both sides are idle: whatever the host's
            // step would have sent the peer has been sent and taken in.
            const peerUnchanged = async (what) => {
                await t.within(peer, async () => (await stateOf(peer)).live?.people.some((p) => p.away), 5000, `the peer to see the host away (${what})`)
                await t.settled([host, peer])
                t.eq(trimmed(await textOf(peer)), peersNote, `the peer’s note unchanged (${what})`)
                t.eq((await caretsOf(peer)).length, 0, `no caret of the host’s on the peer (${what})`)
                t.eq((await caretsOf(host)).length, 0, `no caret of the peer’s on the host (${what})`)
                t.expect(!(await liveOf(host)), `the host not live in another file (${what})`)
            }

            t.step('the host opens its device settings file')
            const field = host.locator('.mac-titlebar .cm-toolbar-input').first()
            await field.click()
            await host.keyboard.press('Control+KeyA')
            await typeKeys(host, 'Settings')
            await waitFor(host, () => host.evaluate(() => [...document.querySelectorAll('.cm-search-result-label')].some((r) => r.textContent.startsWith('Change settings for'))), 5000, 'the settings mode')
            for (let i = 0; i < 3; i++) {
                const scope = await host.locator('.cm-search-result-label', { hasText: 'Change settings for' }).first().textContent()
                if (/this device/.test(scope)) break
                await host.locator('.cm-search-result-label', { hasText: 'Change settings for' }).first().click()
            }
            await host.locator('.cm-search-result-label', { hasText: 'Open the settings file' }).first().click()
            await t.within(host, async () => /\.settings\/.*devices\//.test((await fileOf(host)) ?? ''), 8000, 'the device settings file open')
            await peerUnchanged('host in the settings file')
            await t.shots('host-in-settings')

            t.step('the host types in it')
            const secret = `secret${Math.random().toString(36).slice(2, 7)}`
            away.push(secret)
            await host.locator('.ezco-mde-code-host .cm-content').first().click()
            await host.keyboard.press('Control+End')
            await typeKeys(host, `\n# ${secret}\n`)
            await peerUnchanged('host typed in the settings file')
            await t.shots('host-typed-settings')

            t.step('the host opens test.md, types a line and an /embed')
            await openFile(host, 'test.md')
            await fileOpen(host, 'test.md')
            const line = sentence('Host')
            away.push(line.trim())
            const first = host.locator('.ezco-mde-body > p').first()
            // Clicked until the caret is in the paragraph: test.md's
            // fences load and move the page under the pointer (each try
            // once the editor is idle again).
            for (let i = 0; i < 5; i++) {
                await idle(host)
                await typeAt(host, first, '')
                if (await host.evaluate(() => window.editor.view.hasFocus() && window.editor.state.selection.$head.parent.textContent.startsWith('This editor supports'))) break
            }
            await host.keyboard.press('Enter')
            await typeKeys(host, line.trim())
            await host.keyboard.press('Enter')
            await slashEmbed(host, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ')
            t.expect((await textOf(host)).includes(line.trim()), 'the host’s line in test.md')
            await peerUnchanged('host typed in test.md')
            await t.shots('host-embed-in-test')

            t.step('nothing of the other files reached the peer')
            const got = await envelopesOf(peer)
            t.expect(got.length > 0, 'the peer heard its live connection')
            // (A `bye` names no note: a connection closing, the live channel's
            // goodbye, `{ t: 'bye', doc: '' }`, carries nothing of any file.)
            t.eq(got.filter((e) => e.doc !== 'demo-sharing' && !(e.t === 'bye' && e.doc === '')).map((e) => `${e.doc}:${e.body.slice(0, 160)}`), [], 'every envelope names the shared note')
            for (const word of [...away, 'youtube.com']) t.expect(!got.some((e) => e.body.includes(word)), `“${word}” in no envelope`)
            t.expect(got.some((e) => e.t === 'away'), 'the peer was told the host is away')
            t.log(`envelopes: ${JSON.stringify(got.map((e) => e.t))}`)

            t.step('the host comes back to the shared note')
            await openFile(host, 'sharing.md')
            await t.within(host, async () => (await fileOf(host)) === 'sharing.md', 10_000, 'sharing.md open again')
            await t.within(host, () => liveOf(host), 8000, 'the host live again by itself')
            await t.within(host, async () => (await suggestionBarsOf(host)).length > 0, 8000, 'the peer’s suggestion still there')
            await t.within(host, async () => (await caretsOf(host)).some((c) => c.visible), 8000, 'the peer’s caret drawn on the host again')
            await t.within(peer, async () => (await caretsOf(peer)).some((c) => c.visible), 8000, 'the host’s caret drawn on the peer again')
            for (const word of away) t.expect(!(await textOf(peer)).includes(word), `“${word}” not in the peer’s note`)
            t.log(`statuses: host ${await statusOf(host)} · peer ${await statusOf(peer)}`)
            await t.shots('host-back')
        },
    },
]
