// SPDX-License-Identifier: AGPL-3.0-only
// ==============================================================================
// Mission 10, item 5: the demo's defaults
// ==============================================================================
//
// The maintainer: "`markdown-editor` demo: peer support, and tabs and splits
// should be enabled by default. (?peer can still be a place to see multiple
// editors at once)."
//
// Every other scenario opens the page it was written against (lib.mjs,
// `pinned`: the plain address is `?notabs&nopeer` for them). These open the
// demo's own defaults (`?defaults`, a flag the demo does not read) and its
// off switches, and drive them as a person does:
//
// - `defaults-plain-shares-live-with-a-peer-pane`: the plain URL is a
//   workspace on `test.md` (a tab strip, ⌘\ splits it); its palette has
//   the sharing commands and "Open a peer pane", which opens one beside
//   the window; the note shared from its tab and the link opened in the
//   peer, both are live and what is typed on either side reaches the other.
// - `defaults-notabs-still-shares`: `?notabs` is the single editor, and
//   still shares.
// - `defaults-nopeer-no-sharing`: `?nopeer` is the workspace with no share
//   command, no peer command and no device key made.
// - `defaults-both-off-the-page-as-it-was`: both switches: the single
//   editor, no sharing; and what the runner pins a plain address to.
// - `defaults-peer-side-by-side`: `?peer` is two single editors side by
//   side on the sharing note, `?peer=3` three.
// - `defaults-ws-workspace-shares-and-joins`: `?ws` is the plain page on the
//   relay, a workspace: one window shares a note from its tab, another
//   joins it in a tab of its own (the link pasted in the tab's field), both
//   live, typing both ways.
// - `defaults-share-in-tabs`: what sharing in a workspace holds
//   (demo/sharing.ts, `sharesInTabs`): the live note opened in a second
//   pane is read-only there and says so; with the live tab closed the
//   other tab holds the share and is live with the peer again; after a
//   reload the share is back in the tab of its note, live.

import { DEFAULTS, drawn, frames, idle, openPalette, pasteText, pinned, ready, runCommand, shareNote, stateOf, typeKeys, waitFor } from './lib.mjs'

export const scenarios = []

// ------------------------------------------------------------------------------
// Reading
// ------------------------------------------------------------------------------

/** What the page is: its workspace (panes and their files), its windows,
 *  what its header says, the device key it keeps. */
const pageOf = (page) =>
    page.evaluate(() => ({
        workspace: !!window.workspace,
        panes: document.querySelectorAll('.ezco-mde-workspace > .ezco-mde-pane').length,
        strips: document.querySelectorAll('.ezco-mde-pane-head > .ezco-mde-pane-bar:not([hidden]) .cm-toolbar-strip').length,
        windows: [...document.querySelectorAll('.mac-window')].map((w) => {
            const r = w.getBoundingClientRect()
            return { left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), peer: w.classList.contains('mac-window--peer') }
        }),
        header: document.querySelector('.dev-header')?.textContent ?? '',
        links: [...document.querySelectorAll('.dev-header a')].map((a) => [a.textContent.trim(), a.getAttribute('href')]),
        file: window.editor.storage.testing.state().file.path,
        device: localStorage.getItem('ezco-demo-device') !== null,
        editors: (window.editors ?? []).length,
        share: !!window.editor.storage.share?.options,
    }))

/** The palette's rows with `text` typed, then the palette put away. */
async function paletteRows(page, text) {
    await openPalette(page)
    await typeKeys(page, text)
    await frames(page)
    const rows = await page.evaluate(() => [...document.querySelectorAll('.cm-search-result-label')].filter((row) => row.getBoundingClientRect().height > 0).map((row) => row.textContent.trim()))
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await frames(page)
    return rows
}

const has = (rows, name) => rows.some((row) => row.includes(name))

/** The peer pane's editor state (`window.peer`). */
const peerState = (page) => page.evaluate(() => window.peer?.storage.testing.state() ?? null)
const peerText = (page) => page.evaluate(() => window.peer?.getText() ?? '')
/** The text of the tab's editor that shows `path` in the page's window. */
const tabText = (page) => page.evaluate(() => window.workspace.panes().flatMap((pane) => pane.editors()).map((editor) => ({ path: editor.storage.testing.state().file.path, text: editor.getText(), live: editor.storage.testing.state().live?.on ?? false, shares: editor.storage.share.shares().length, editable: editor.isEditable })))

/** The link opened in the peer pane by its field, as a person does: a
 *  click on the field, the link pasted, Enter on "Open share link". */
async function joinInPeer(page, link) {
    await page.locator('.mac-window--peer .cm-toolbar-input').first().click()
    await pasteText(page, link)
    await waitFor(page, () => page.evaluate(() => [...document.querySelectorAll('.mac-window--peer .cm-search-results .cm-search-result.selected, .mac-window--peer .cm-search-results [aria-selected="true"]')].some((row) => /Open share link/.test(row.textContent ?? ''))), 5000, 'the "Open share link" prompt in the peer, selected')
    await page.keyboard.press('Enter')
    await waitFor(page, async () => (await peerText(page)).trim().length > 0, 30_000, 'the shared note to open in the peer')
}

/** `words` typed at the end of the first line of prose of the note in
 *  `scope` (a paragraph, or a list item's: the sharing note is a list). */
async function typeIn(page, scope, words) {
    await page.locator(`${scope} .ezco-mde-body:visible :is(p, li p)`).filter({ hasText: /\S/ }).first().click()
    await drawn(page)
    await page.keyboard.press('End')
    await drawn(page)
    await page.keyboard.type(words, { delay: 15 })
}

const WINDOW = '.mac-window:not(.mac-window--peer)'
const PEER = '.mac-window--peer'

/** The plain page with a peer pane open, the note shared from its tab,
 *  joined in the peer, both live. */
async function sharedWithPeerPane(t, page) {
    t.step('"Open a peer pane" from the palette: a pane beside the window')
    await runCommand(page, 'Open a peer pane')
    await waitFor(page, () => page.evaluate(() => !!window.peer), 10_000, 'the peer made')
    t.step('"Share this note…" from the tab, the link opened in the peer')
    const link = await shareNote(page, 'edit')
    await page.keyboard.press('Escape')
    await joinInPeer(page, link)
    await t.within(page, async () => (await stateOf(page)).live?.on && (await peerState(page))?.live?.on, 30_000, 'both sides live')
    await t.within(page, async () => ((await stateOf(page)).share?.peers ?? 0) >= 1, 15_000, 'the tab’s share sees its peer')
    return link
}

// ------------------------------------------------------------------------------
// The defaults
// ------------------------------------------------------------------------------

scenarios.push({
    name: 'defaults-plain-shares-live-with-a-peer-pane',
    tags: ['defaults', 'tabs', 'peer', 'accept'],
    async run(t) {
        const page = await t.side('reader', DEFAULTS)
        await page.setViewportSize({ width: 1400, height: 900 })
        const at = await pageOf(page)
        t.log('page', JSON.stringify(at))
        t.step('the plain URL: a workspace on test.md, sharing on, no peer pane')
        t.expect(at.workspace && at.panes === 1 && at.strips === 1, `a workspace of one pane with its tab strip (${JSON.stringify([at.workspace, at.panes, at.strips])})`)
        t.eq(at.file, 'test.md', 'the note shown first')
        t.eq(at.windows.length, 1, 'one window: no peer pane until asked for')
        t.expect(at.share && /sharing/.test(at.header), `sharing is on, and the header says so (${at.header})`)
        t.expect(at.links.some(([text, href]) => text === 'single editor' && /notabs/.test(href)), `the header links to the single editor (${JSON.stringify(at.links)})`)
        await t.shot(page, 'plain')

        t.step('the palette offers the sharing commands and the peer pane')
        const rows = await paletteRows(page, 'share')
        t.log('rows for "share"', JSON.stringify(rows))
        t.expect(has(rows, 'Share this note'), '"Share this note…" in the palette')
        t.expect(has(rows, 'Open share link'), '"Open share link…" in the palette')
        t.expect(has(await paletteRows(page, 'peer pane'), 'Open a peer pane'), '"Open a peer pane" in the palette')

        await sharedWithPeerPane(t, page)
        const two = await pageOf(page)
        t.expect(two.windows.length === 2 && two.windows[1].peer && two.windows[1].left >= two.windows[0].right - 1, `the peer beside the window (${JSON.stringify(two.windows)})`)
        t.expect(two.workspace, 'the window is still the workspace')

        t.step('typed in the tab, it shows in the peer; typed in the peer, it shows in the tab')
        const mine = `Tab ${Math.random().toString(36).slice(2, 7)}.`
        const theirs = `Peer ${Math.random().toString(36).slice(2, 7)}.`
        await typeIn(page, WINDOW, ` ${mine}`)
        await t.within(page, async () => (await peerText(page)).includes(mine), 15_000, 'the tab’s words in the peer')
        await typeIn(page, PEER, ` ${theirs}`)
        await t.within(page, () => page.evaluate((w) => window.workspace.focused().editor.getText().includes(w), theirs), 15_000, 'the peer’s words in the tab')
        await t.shot(page, 'live')

        t.step('⌘\\ splits the window')
        await page.locator(`${WINDOW} .ezco-mde-pane-body:not([hidden]) .ezco-mde-body`).first().click()
        await drawn(page)
        await page.keyboard.press('Control+Backslash')
        await t.within(page, async () => (await pageOf(page)).panes === 2, 5000, 'two panes')
    },
})

scenarios.push({
    name: 'defaults-notabs-still-shares',
    tags: ['defaults', 'peer', 'accept'],
    async run(t) {
        const page = await t.side('reader', `${DEFAULTS}&notabs`)
        const at = await pageOf(page)
        t.log('page', JSON.stringify(at))
        t.expect(!at.workspace && at.panes === 0, 'no workspace: the single editor')
        t.eq(at.file, 'test.md', 'the note shown first')
        t.expect(at.share && /sharing/.test(at.header), 'sharing is on')
        t.expect(at.links.some(([text]) => text === 'tabs and splits'), `the header links back to the workspace (${JSON.stringify(at.links)})`)
        const rows = await paletteRows(page, 'share')
        t.expect(has(rows, 'Share this note'), `"Share this note…" in the palette (${JSON.stringify(rows)})`)
        t.step('shared: a link is made and the note goes live')
        const link = await shareNote(page, 'edit')
        t.expect(/#.*share=/.test(link), `a share link (${link.slice(0, 60)}…)`)
        await t.within(page, async () => (await stateOf(page)).live?.on, 15_000, 'live')
    },
})

scenarios.push({
    name: 'defaults-nopeer-no-sharing',
    tags: ['defaults', 'tabs', 'accept'],
    async run(t) {
        const page = await t.side('reader', `${DEFAULTS}&nopeer`)
        const at = await pageOf(page)
        t.log('page', JSON.stringify(at))
        t.expect(at.workspace && at.panes === 1, 'the workspace')
        t.expect(!at.share, 'no share option on the editor')
        t.expect(!at.device, 'no device key made')
        t.expect(!/sharing/.test(at.header), `the header says nothing of sharing (${at.header})`)
        const rows = [...(await paletteRows(page, 'share')), ...(await paletteRows(page, 'peer'))]
        t.log('rows', JSON.stringify(rows))
        t.expect(!has(rows, 'Share this note') && !has(rows, 'Open share link') && !has(rows, 'Open a peer pane'), 'no sharing command and no peer command in the palette')
    },
})

scenarios.push({
    name: 'defaults-both-off-the-page-as-it-was',
    tags: ['defaults', 'accept'],
    async run(t) {
        t.eq(pinned(''), '?notabs&nopeer', 'what the runner pins a plain address to')
        t.eq(pinned('?tabs'), '?tabs&nopeer', 'and `?tabs`')
        t.eq(pinned('?ws'), '?ws&notabs', 'and the host’s `?ws`')
        const page = await t.side('reader', `${DEFAULTS}&notabs&nopeer`)
        const at = await pageOf(page)
        t.log('page', JSON.stringify(at))
        t.expect(!at.workspace && at.panes === 0 && at.windows.length === 1, 'the single editor in its window')
        t.expect(!at.share && !at.device, 'no share option, no device key')
        t.eq(at.file, 'test.md', 'the note shown first')
        t.expect(!/sharing/.test(at.header), 'the header says nothing of sharing')
        const rows = [...(await paletteRows(page, 'share')), ...(await paletteRows(page, 'peer'))]
        t.expect(!has(rows, 'Share this note') && !has(rows, 'Open a peer pane'), `no sharing command (${JSON.stringify(rows)})`)
        // The toolbar is in the window's title bar, as it was.
        t.expect(await page.evaluate(() => !!document.querySelector('.mac-titlebar .mac-titlebar-toolbar .cm-toolbar-input')), 'the search in the title bar')
    },
})

scenarios.push({
    name: 'defaults-peer-side-by-side',
    tags: ['defaults', 'peer', 'accept'],
    async run(t) {
        for (const [query, count] of [['?peer', 2], ['?peer=3', 3]]) {
            t.step(`${query}: ${count} editors side by side`)
            const context = await t.newContext()
            await context.addInitScript(() => localStorage.removeItem('ezco-demo-seeds'))
            const page = await context.newPage()
            await page.setViewportSize({ width: 1400, height: 900 })
            await page.goto(t.address(query), { waitUntil: 'domcontentloaded' })
            await ready(page, { withText: true })
            await waitFor(page, () => page.evaluate((n) => (window.editors ?? []).length === n, count), 15_000, `${count} editors`)
            await idle(page)
            const at = await pageOf(page)
            t.log(query, JSON.stringify(at))
            t.expect(!at.workspace && at.panes === 0, `${query}: single editors, no workspace`)
            t.eq(at.windows.length, count, `${query}: a window each`)
            const sorted = [...at.windows].sort((a, b) => a.left - b.left)
            t.expect(sorted.every((w, i) => i === 0 || (w.left >= sorted[i - 1].right - 1 && Math.abs(w.top - sorted[0].top) <= 1)), `${query}: side by side (${JSON.stringify(at.windows)})`)
            t.eq(at.file, 'sharing.md', `${query}: the sharing note first`)
            await t.shot(page, query.replace(/\W+/g, '-'))
            await page.close()
        }
    },
})

scenarios.push({
    name: 'defaults-ws-workspace-shares-and-joins',
    tags: ['defaults', 'tabs', 'peer', 'accept'],
    async run(t) {
        // Two windows on the relay, each the default page (a workspace).
        const host = await t.side('host', `${DEFAULTS}&ws`)
        const joiner = await t.side('joiner', `${DEFAULTS}&ws`)
        for (const page of [host, joiner]) {
            const at = await pageOf(page)
            t.expect(at.workspace && at.panes === 1 && /sharing · ws/.test(at.header), `a workspace on the relay (${at.header})`)
            t.eq(at.file, 'sharing.md', 'opened on the sharing note, as a page that asks for sharing by name')
        }
        t.step('the host shares its note from its tab')
        const link = await shareNote(host, 'edit')
        await host.keyboard.press('Escape')
        t.step('the joiner opens the link in its tab’s field')
        await joiner.locator('.ezco-mde-pane-head > .ezco-mde-pane-bar:not([hidden]) .cm-toolbar-input').first().click()
        await pasteText(joiner, link)
        await waitFor(joiner, () => joiner.evaluate(() => [...document.querySelectorAll('.cm-search-results .cm-search-result.selected, .cm-search-results [aria-selected="true"]')].some((row) => /Open share link/.test(row.textContent ?? ''))), 5000, 'the "Open share link" prompt, selected')
        await joiner.keyboard.press('Enter')
        await t.within(joiner, async () => (await stateOf(joiner)).share?.role === 'contributor' || (await stateOf(joiner)).share?.id, 30_000, 'the joiner holds the share')
        await t.within(host, async () => (await stateOf(host)).live?.on && (await stateOf(joiner)).live?.on, 30_000, 'both live')
        const joined = await pageOf(joiner)
        t.expect(joined.workspace && joined.panes === 1, 'the joiner is still a workspace of one pane')
        t.step('typed on each side, it shows on the other')
        const mine = `Host ${Math.random().toString(36).slice(2, 7)}.`
        const theirs = `Joiner ${Math.random().toString(36).slice(2, 7)}.`
        await typeIn(host, WINDOW, ` ${mine}`)
        await t.within(joiner, () => joiner.evaluate((w) => window.editor.getText().includes(w), mine), 20_000, 'the host’s words in the joiner’s tab')
        await typeIn(joiner, WINDOW, ` ${theirs}`)
        await t.within(host, () => host.evaluate((w) => window.editor.getText().includes(w), theirs), 20_000, 'the joiner’s words in the host’s tab')
        await t.shots('ws-live')

        t.step('the joiner reloads: the share joined again in a tab of its own, live')
        await idle(joiner)
        await joiner.reload({ waitUntil: 'domcontentloaded' })
        await ready(joiner, { withText: true })
        const tabs = await t.within(joiner, async () => {
            const all = await tabText(joiner)
            return all.some((tab) => tab.shares === 1 && tab.live && tab.text.includes(mine)) ? all : null
        }, 30_000, 'a tab holds the joined share again, live, with the note')
        t.log('joiner tabs after the reload', JSON.stringify((tabs ?? []).map(({ text, ...rest }) => rest)))
        t.expect(tabs && tabs.filter((tab) => tab.shares === 1).length === 1, 'one tab holds it')
        const more = `More ${Math.random().toString(36).slice(2, 7)}.`
        await typeIn(host, WINDOW, ` ${more}`)
        await t.within(joiner, async () => (await tabText(joiner)).some((tab) => tab.text.includes(more)), 20_000, 'what the host types next reaches it')
        await t.shot(joiner, 'joiner-reloaded')
    },
})

// ------------------------------------------------------------------------------
// Sharing in a workspace: what holds
// ------------------------------------------------------------------------------

scenarios.push({
    name: 'defaults-share-in-tabs',
    tags: ['defaults', 'tabs', 'peer', 'accept'],
    async run(t) {
        // A context of the scenario's own, without the harness's reseeding
        // on every load (`seedsAfresh`): the reload below must find the
        // note as it was left, with the id live mode gave it.
        const context = await t.newContext()
        const page = await context.newPage()
        await page.setViewportSize({ width: 1400, height: 900 })
        await page.goto(t.address(DEFAULTS), { waitUntil: 'domcontentloaded' })
        await ready(page, { withText: true })
        await sharedWithPeerPane(t, page)

        t.step('the live note opened in a second pane: read-only there, with a sentence')
        await page.locator(`${WINDOW} .ezco-mde-pane-body:not([hidden]) .ezco-mde-body`).first().click()
        await drawn(page)
        await page.keyboard.press('Control+Backslash')
        await waitFor(page, async () => (await pageOf(page)).panes === 2, 5000, 'two panes')
        // The new pane's field opens with its dropdown: the note chosen in it.
        await waitFor(page, () => page.evaluate(() => {
            const pane = document.querySelectorAll('.ezco-mde-workspace > .ezco-mde-pane')[1]
            const input = pane?.querySelector('.ezco-mde-pane-head > .ezco-mde-pane-bar:not([hidden]) .cm-toolbar-input')
            return !!input && document.activeElement === input && pane.querySelectorAll('.ezco-mde-pane-head > .ezco-mde-pane-bar:not([hidden]) .cm-search-results .cm-search-result').length > 0
        }), 5000, 'the new pane’s field open')
        await typeKeys(page, 'test.md')
        await waitFor(page, () => page.evaluate(() => [...document.querySelectorAll('.ezco-mde-workspace > .ezco-mde-pane')[1].querySelectorAll('.ezco-mde-pane-head > .ezco-mde-pane-bar:not([hidden]) .cm-search-results .cm-search-result-label')].some((row) => row.textContent?.includes('test.md'))), 5000, 'a row for test.md')
        await page.keyboard.press('Enter')
        const second = await t.within(page, async () => {
            const tabs = await tabText(page)
            return tabs.length === 2 && tabs.every((tab) => tab.path === 'test.md') && tabs.some((tab) => !tab.editable) ? tabs : null
        }, 10_000, 'the second pane shows the note, read-only')
        t.log('tabs', JSON.stringify((second ?? []).map(({ text, ...rest }) => rest)))
        t.expect(second && second.filter((tab) => tab.live).length === 1 && second.filter((tab) => tab.shares === 1).length === 1, 'one tab holds the share and is live')
        t.expect(await page.evaluate(() => document.querySelectorAll('.ezco-mde-workspace > .ezco-mde-pane')[1].textContent.includes('being edited live in another tab')), 'the second pane says why')
        await t.shot(page, 'second-pane-read-only')
        const lost = `Lost ${Math.random().toString(36).slice(2, 7)}`
        await page.locator('.ezco-mde-workspace > .ezco-mde-pane').nth(1).locator('.ezco-mde-pane-body:not([hidden]) .ezco-mde-body > p').filter({ hasText: /\S/ }).first().click()
        await page.keyboard.type(lost, { delay: 10 })
        await frames(page)
        t.expect(!(await tabText(page)).some((tab) => tab.text.includes(lost)) && !(await peerText(page)).includes(lost), 'typed there, nothing is written')

        t.step('the live tab closed: the other tab holds the share and is live with the peer again')
        await page.locator('.ezco-mde-workspace > .ezco-mde-pane').nth(0).locator('.ezco-mde-pane-body:not([hidden]) .ezco-mde-body').first().click()
        await drawn(page)
        await page.keyboard.press('Control+Alt+KeyW')
        await t.within(page, async () => {
            const tabs = await tabText(page)
            return tabs.length === 1 && tabs[0].path === 'test.md' && tabs[0].shares === 1 && tabs[0].live && tabs[0].editable
        }, 20_000, 'the remaining tab holds the share, live and editable')
        const again = `Again ${Math.random().toString(36).slice(2, 7)}.`
        await typeIn(page, WINDOW, ` ${again}`)
        await t.within(page, async () => (await peerText(page)).includes(again), 20_000, 'its words reach the peer')
        const back = `Back ${Math.random().toString(36).slice(2, 7)}.`
        await typeIn(page, PEER, ` ${back}`)
        await t.within(page, async () => (await tabText(page))[0].text.includes(back), 20_000, 'and the peer’s reach it')
        await t.shot(page, 'after-close')

        t.step('a reload: the share back in the tab of its note, live')
        await idle(page)
        await page.reload({ waitUntil: 'domcontentloaded' })
        await ready(page, { withText: true })
        await t.within(page, async () => {
            const tabs = await tabText(page)
            return tabs.length === 1 && tabs[0].path === 'test.md' && tabs[0].shares === 1 && tabs[0].live
        }, 30_000, 'one tab on the note, holding its share, live again')
        t.expect((await tabText(page))[0].text.includes(again), 'with what was typed before the reload')
    },
})
