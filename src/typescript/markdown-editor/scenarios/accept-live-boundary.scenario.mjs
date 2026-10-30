// ==============================================================================
// Acceptance pass, stream live-boundary (mission 3): items 1 and 5b
// ==============================================================================
//
// Written by the acceptance subagent without reading the stream's code: the
// maintainer's two-browser sequences, step by step, with what the peer and
// the host show checked at every step. Real input only (lib.mjs).
import { sharedPair, typeAt, textOf, markdownOf, statusOf, caretsOf, titleBarOf, openFile, runCommand, sentence, waitFor, suggestionBarsOf, suggestedTextOf, joinByToolbar, shareNote, drawnCaretPositionsOf, caretPositionOf } from './lib.mjs'

const YT = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'

/** What each side shows now, logged, with a shot of each. */
async function look(t, name) {
    const out = {}
    for (const [side, page] of [['host', t._host], ['peer', t._peer]]) {
        if (!page) continue
        const s = {
            field: (await titleBarOf(page)).field,
            rows: (await titleBarOf(page)).rows,
            status: await statusOf(page),
            carets: await caretsOf(page),
            drawnAt: await drawnCaretPositionsOf(page).catch(() => null),
            ownCaret: await caretPositionOf(page).catch(() => null),
            suggested: await suggestedTextOf(page).catch(() => null),
            textLen: (await textOf(page)).length,
        }
        out[side] = s
        t.log(`${name} ${side}: ${JSON.stringify(s)}`)
    }
    await t.shots(name)
    return out
}

/** The settings mode's "Open the settings file" row, by the title bar. */
async function openSettingsFile(page, { global = false } = {}) {
    await page.locator('.mac-titlebar .cm-toolbar-input').first().click()
    await page.keyboard.press('Control+KeyA')
    await page.keyboard.type('settings', { delay: 20 })
    // Typing "settings" may enter the settings mode by itself; else its row.
    await page.waitForTimeout(500)
    if (!(await page.locator('.cm-search-result-label', { hasText: /Open the settings file/ }).count())) {
        await waitFor(page, () => page.locator('.cm-search-result-label', { hasText: /^Settings$/ }).count(), 3000, 'the Settings row')
        await page.locator('.cm-search-result-label', { hasText: /^Settings$/ }).first().click()
    }
    await waitFor(page, () => page.locator('.cm-search-result-label', { hasText: /Open the settings file/ }).count(), 3000, 'the settings file row')
    if (global) {
        await page.locator('.cm-search-result-label', { hasText: /Change settings for/ }).first().click()
        await page.waitForTimeout(300)
    }
    const row = page.locator('.cm-search-result-label', { hasText: /Open the settings file/ }).first()
    const label = await row.textContent()
    await row.click()
    return label
}

/** Type at the end of whatever code editor (cm-content) is focused page-wide. */
async function typeInCode(page, text) {
    const content = page.locator('.cm-content[contenteditable="true"]').last()
    await content.click()
    await page.keyboard.press('Control+End')
    await page.keyboard.press('Enter')
    await page.keyboard.type(text, { delay: 25 })
}

/** Type at the end of the open note, on a new paragraph. */
async function typeAtNoteEnd(page, text) {
    await page.locator('.ezco-mde-body').first().click({ position: { x: 40, y: 20 } })
    await page.keyboard.press('Control+End')
    await page.keyboard.press('Enter')
    await page.keyboard.type(text, { delay: 25 })
}

/** After the end of `locator`'s block: Enter, the /embed slash command,
 *  the URL, Enter. */
async function embedAfter(t, page, locator, url, tag) {
    await typeAt(page, locator, '')
    await page.keyboard.press('Enter')
    await page.keyboard.type('/embed', { delay: 40 })
    await page.waitForTimeout(500)
    await t.shot(page, `${tag}-slash-menu`)
    await page.keyboard.press('Enter')
    await page.waitForTimeout(500)
    await t.shot(page, `${tag}-after-enter`)
    await page.keyboard.type(url, { delay: 10 })
    await page.waitForTimeout(300)
    await t.shot(page, `${tag}-url-typed`)
    await page.keyboard.press('Enter')
    await page.waitForTimeout(1500)
}

/** Whether the peer shows none of `markers`, and all of `keeps`. */
async function peerCheck(t, step, { keeps = [], never = [] }) {
    const peer = t._peer
    const text = await textOf(peer)
    const md = await markdownOf(peer)
    for (const k of keeps) t.expect(text.includes(k), `${step}: the peer still shows "${k.slice(0, 40)}"`)
    for (const n of never) t.expect(!text.includes(n) && !md.includes(n), `${step}: the peer never shows "${n.slice(0, 40)}"`)
    return text
}

function boundary(rights) {
    return {
        name: `accept-5b-${rights}`,
        tags: ['accept', '5b'],
        timeout: 400_000,
        async run(t) {
            const { host, peer } = await sharedPair(t, rights)
            t._host = host
            t._peer = peer
            t.step('settle')
            await t.within(peer, async () => (await caretsOf(peer)).some((c) => c.visible) && (await caretsOf(host)).some((c) => c.visible), 10_000, 'both carets drawn on both sides')
            const s0 = await look(t, 'settled')
            const base = await textOf(peer)
            const hostBase = await textOf(host)
            t.expect(base.trim() === hostBase.trim(), 'the peer shows the host\'s note')
            const keepA = base.slice(0, 30)
            const keepB = base.trim().slice(-30)

            t.step('peer types (suggests under comment)')
            const said = sentence('peer')
            await typeAt(peer, peer.locator('.ezco-mde-body li p').first(), said)
            await t.within(host, async () => ((await textOf(host)) + (await suggestedTextOf(host))).includes(said.trim().slice(0, 20)), 5000, 'the host to show the peer\'s words')
            t.log('peer suggestion bars', JSON.stringify(await suggestionBarsOf(peer)), 'host bars', JSON.stringify(await suggestionBarsOf(host)))
            await look(t, 'peer-typed')

            t.step('host opens the device settings file')
            const label = await openSettingsFile(host)
            t.log('opened', label)
            await host.waitForTimeout(2000)
            let l = await look(t, 'host-in-settings')
            await peerCheck(t, 'host in settings', { keeps: [keepA, keepB, said.trim().slice(0, 20)], never: ['theo', 'devices', 'comments:', 'keys:'] })
            t.expect(!l.host.carets.some((c) => c.visible), 'host in settings: no caret from the peer drawn in the settings file')
            t.log('peer status while host away:', l.peer.status, 'carets', JSON.stringify(l.peer.carets))

            t.step('host types in the settings file')
            const secret = `# hostsecret${Math.random().toString(36).slice(2, 7)}`
            await typeInCode(host, secret)
            await host.waitForTimeout(2500)
            l = await look(t, 'host-typed-settings')
            await peerCheck(t, 'host typed in settings', { keeps: [keepA, keepB], never: [secret.slice(2)] })

            t.step('host opens another note and embeds')
            await openFile(host, 'scratch.md')
            await host.waitForTimeout(1500)
            await look(t, 'host-in-scratch')
            const mark = `hostscratch${Math.random().toString(36).slice(2, 7)}`
            await typeAt(host, host.locator('.ezco-mde-body > p').first(), ' ' + mark)
            await embedAfter(t, host, host.locator('.ezco-mde-body > p').first(), YT, 'embed1')
            await embedAfter(t, host, host.locator('.ezco-mde-body li p').last(), 'https://www.youtube.com/watch?v=9bZkp7q19f0', 'embed2')
            await host.waitForTimeout(2000)
            l = await look(t, 'host-embedded')
            t.log('host scratch md tail', JSON.stringify((await markdownOf(host)).slice(-300)))
            t.expect(!l.host.carets.some((c) => c.visible), 'host in scratch: no caret from the peer')
            await peerCheck(t, 'host embedded in scratch', { keeps: [keepA, keepB], never: [mark, 'dQw4w9WgXcQ', '9bZkp7q19f0', 'youtube'] })

            t.step('peer types while host is away')
            const said2 = sentence('peer-away')
            await typeAt(peer, peer.locator('.ezco-mde-body li p').last(), said2)
            await peer.waitForTimeout(1000)
            await look(t, 'peer-typed-away')

            t.step('host comes back to sharing.md')
            await openFile(host, 'sharing.md')
            await host.waitForTimeout(2500)
            await t.within(host, async () => (await caretsOf(host)).some((c) => c.visible), 8000, 'the peer\'s caret back on the host')
            await t.within(peer, async () => (await caretsOf(peer)).some((c) => c.visible), 8000, 'the host\'s caret back on the peer')
            l = await look(t, 'host-back')
            const ht = (await textOf(host)) + (await suggestedTextOf(host))
            t.expect(ht.includes(said.trim().slice(0, 20)), 'host back: the peer\'s first words are there')
            t.expect(ht.includes(said2.trim().slice(0, 20)), 'host back: the words the peer typed while the host was away are there')
            await peerCheck(t, 'host back', { keeps: [keepA, keepB, said.trim().slice(0, 20), said2.trim().slice(0, 20)], never: [mark, 'dQw4w9WgXcQ', secret.slice(2)] })

            t.step('host types back in the shared note')
            const hs = sentence('host')
            await typeAt(host, host.locator('.ezco-mde-body li p').nth(1), hs)
            await t.within(peer, async () => (await textOf(peer)).includes(hs.trim().slice(0, 20)), 5000, 'the peer to show the host\'s words after coming back')
            await look(t, 'host-typed-back')
        },
    }
}


/** Whether `viewer` draws `actor`'s caret where the actor's own caret is
 *  (the same position, or that less the actor's suggested text the viewer
 *  holds outside its document). */
async function caretAgrees(viewer, actor) {
    const own = await caretPositionOf(actor)
    const drawn = await drawnCaretPositionsOf(viewer)
    const delta = (await textOf(actor)).length - (await textOf(viewer)).length
    return drawn.some((d) => Math.abs(d - own) <= 1 || Math.abs(d - (own - delta)) <= 1) ? { own, drawn } : null
}

function caretFollows(rights) {
    return {
        name: `accept-carets-${rights}`,
        tags: ['accept', '1'],
        async run(t) {
            const { host, peer } = await sharedPair(t, rights)
            t._host = host; t._peer = peer
            t.step('settle')
            await t.within(peer, async () => (await caretsOf(peer)).some((c) => c.visible) && (await caretsOf(host)).some((c) => c.visible), 10_000, 'both carets drawn on both sides, without any action')
            const l0 = await look(t, 'settled')
            for (const side of ['host', 'peer']) {
                t.expect(/live/.test(l0[side].status ?? ''), `${side}: the status says live without any action (${l0[side].status})`)
                t.expect(!/Joining/.test(JSON.stringify(l0[side].rows)) && !/Joining/.test(l0[side].field ?? ''), `${side}: no "Joining…" left in the title bar`)
            }
            // The dropdown, opened again by a click on the field, after the join.
            await peer.locator('.mac-titlebar .cm-toolbar-input').first().click()
            await peer.waitForTimeout(500)
            const rows = (await titleBarOf(peer)).rows
            t.log('peer dropdown after join', JSON.stringify(rows))
            t.expect(!rows.some((r) => /Joining/.test(r)), 'the peer\'s dropdown, opened after the join, says no "Joining…"')
            await t.shot(peer, 'dropdown-after-join')
            await peer.keyboard.press('Escape')

            t.step('peer clicks into item 2 (no typing)')
            await typeAt(peer, peer.locator('.ezco-mde-body li p').nth(1), '')
            await t.within(host, () => caretAgrees(host, peer), 4000, 'the host draws the peer\'s caret where the peer clicked')
            await look(t, 'peer-clicked')

            t.step('peer types at the end of item 1')
            const said = sentence('peer')
            await typeAt(peer, peer.locator('.ezco-mde-body li p').first(), said)
            await t.within(host, () => caretAgrees(host, peer), 5000, 'the host draws the peer\'s caret at the end of what the peer typed')
            await look(t, 'peer-typed')
            await host.waitForTimeout(3000)
            t.log('agree +3s', JSON.stringify(await caretAgrees(host, peer)))
            await look(t, 'peer-typed-3s')

            t.step('host types at the end of item 3')
            const hs = sentence('host')
            await typeAt(host, host.locator('.ezco-mde-body li p').nth(2), hs)
            await t.within(peer, () => caretAgrees(peer, host), 5000, 'the peer draws the host\'s caret at the end of what the host typed')
            await t.within(peer, async () => (await textOf(peer)).includes(hs.trim().slice(0, 18)), 5000, 'the peer shows the host\'s words')
            await look(t, 'host-typed')
        },
    }
}


/** A third context, a second peer, joining by its title bar. */
async function secondPeer(t, peer, link) {
    const context = await t.newContext()
    const page = await context.newPage()
    await page.goto(`${t.url}?join&ws`, { waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() => !!window.editor && !!document.querySelector('.ezco-mde-body'), null, { timeout: 120_000 })
    await page.waitForTimeout(500)
    await joinByToolbar(page, link)
    t._close = () => t.leave(page)
    return page
}

/** Create a note by the title bar: its path typed, "Create new file".
 *  Whether the command was offered (a share's commenter gets none of the
 *  commands that name a file: then the field is put back, Escape). */
async function createNote(page, name) {
    await page.locator('.mac-titlebar .cm-toolbar-input').first().click()
    await page.keyboard.press('Control+KeyA')
    await page.keyboard.type(name, { delay: 15 })
    const row = page.locator('.cm-search-result-label', { hasText: `Create new file "${name}"` }).first()
    // (Firefox: the list waits for the vault's search, seconds over OPFS.)
    const offered = await row.waitFor({ timeout: 20_000 }).then(() => true, () => false)
    if (!offered) {
        createNote.rows = (await titleBarOf(page)).rows
        await page.keyboard.press('Escape')
        return false
    }
    await row.click()
    await page.waitForTimeout(1000)
    return true
}

const neighbours = (rights) => ({
    name: `accept-neighbours-${rights}`,
    tags: ['accept', 'neighbours'],
    timeout: 400_000,
    async run(t) {
        const { host, peer, link } = await sharedPair(t, rights)
        t._host = host; t._peer = peer
        await t.within(peer, async () => (await caretsOf(peer)).some((c) => c.visible) && (await caretsOf(host)).some((c) => c.visible), 10_000, 'both carets drawn')
        await look(t, 'settled')
        const base = await textOf(peer)

        t.step('peer looks for the host\'s files')
        await peer.locator('.mac-titlebar .cm-toolbar-input').first().click()
        await peer.keyboard.press('Control+KeyA')
        await peer.keyboard.type('README', { delay: 20 })
        await peer.waitForTimeout(800)
        const r1 = (await titleBarOf(peer)).rows
        t.log('peer search README', JSON.stringify(r1))
        t.expect(!r1.some((r) => /README\.md|no marks/.test(r) && !/Create|Save|Rename/.test(r)), 'the peer finds none of the host\'s files (README.md)')
        await t.shot(peer, 'peer-search-readme')
        await peer.keyboard.press('Control+KeyA')
        await peer.keyboard.type('settings', { delay: 20 })
        await peer.waitForTimeout(800)
        const r2 = (await titleBarOf(peer)).rows
        t.log('peer search settings', JSON.stringify(r2))
        t.expect(!r2.some((r) => /\.settings\/theo/.test(r)), 'the peer finds no host settings file')
        await t.shot(peer, 'peer-search-settings')
        await peer.keyboard.press('Escape')

        t.step('peer navigates away to a note of its own')
        // A commenter may make no file in the share: "Create new file" is not
        // offered; it leaves by its own settings file instead.
        const created = await createNote(peer, 'peer-own.md')
        t.expect(created === (rights === 'edit'), rights === 'edit' ? 'Can edit: "Create new file" offered' : 'Can comment: no "Create new file"')
        if (!created) await openSettingsFile(peer)
        const pmark = `peerown${Math.random().toString(36).slice(2, 7)}`
        if (created) {
            await peer.locator('.ezco-mde-body').first().click()
            await peer.keyboard.type(pmark, { delay: 20 })
        } else {
            await peer.waitForTimeout(1000)
            await typeInCode(peer, `# ${pmark}`)
        }
        await peer.waitForTimeout(2000)
        let l = await look(t, 'peer-away')
        t.expect(!l.host.carets.some((c) => c.visible), 'peer away: the host draws no caret of the peer')
        t.expect(!(await textOf(host)).includes(pmark), 'peer away: the host never shows the peer\'s other note')
        t.expect((await textOf(host)).trim() === base.trim(), 'peer away: the host\'s note unchanged')

        t.step('host types while the peer is away')
        const hs = sentence('host-while-peer-away')
        await typeAt(host, host.locator('.ezco-mde-body li p').nth(1), hs)
        await host.waitForTimeout(1500)
        await look(t, 'host-typed-peer-away')
        t.expect(!(await textOf(peer)).includes(hs.trim().slice(0, 20)), 'peer away: its own note does not receive the host\'s words')

        t.step('peer comes back')
        await openFile(peer, 'sharing.md')
        await t.within(peer, async () => (await textOf(peer)).includes(hs.trim().slice(0, 20)), 8000, 'the peer, back, shows what the host typed meanwhile')
        await t.within(host, async () => (await caretsOf(host)).some((c) => c.visible), 8000, 'the host draws the peer\'s caret again')
        await t.within(peer, async () => (await caretsOf(peer)).some((c) => c.visible), 8000, 'the peer draws the host\'s caret again')
        l = await look(t, 'peer-back')
        t.expect(/live/.test(l.peer.status ?? ''), 'peer back: live again by itself')

        t.step('a same-named note in another folder (host)')
        // A folder of this run's own: a persistent Firefox profile keeps
        // the note an earlier run made, and "Create new file" is not
        // offered for a name already taken.
        const sameName = `docs-${Math.random().toString(36).slice(2, 7)}/sharing.md`
        const made = await createNote(host, sameName)
        if (!made) t.log(`host rows for ${sameName}`, JSON.stringify(createNote.rows), 'field', (await titleBarOf(host)).field)
        t.expect(made, 'the host may make a note of its own')
        const smark = `samename${Math.random().toString(36).slice(2, 7)}`
        await host.locator('.ezco-mde-body').first().click()
        await host.keyboard.type(smark, { delay: 20 })
        await host.waitForTimeout(2000)
        l = await look(t, 'host-in-same-name')
        t.expect(!(await textOf(peer)).includes(smark), 'same name: the peer never shows docs/sharing.md\'s words')
        t.expect(!l.peer.carets.some((c) => c.visible), 'same name: the peer draws no host caret')
        t.expect(!l.host.carets.some((c) => c.visible), 'same name: the host draws no peer caret in docs/sharing.md')
        t.step('peer types while the host is in the same-named note')
        const ps = sentence('peer-sn')
        await typeAt(peer, peer.locator('.ezco-mde-body li p').last(), ps)
        await peer.waitForTimeout(2000)
        t.expect(!(await textOf(host)).includes(ps.trim().slice(0, 15)) && !(await suggestedTextOf(host)).includes(ps.trim().slice(0, 15)), 'same name: the host\'s docs/sharing.md does not receive the peer\'s words')
        await look(t, 'peer-typed-host-in-same-name')
        await openFile(host, 'sharing.md')
        await host.waitForTimeout(2500)
        await look(t, 'host-back-from-same-name')
        t.expect(((await textOf(host)) + (await suggestedTextOf(host))).includes(ps.trim().slice(0, 15)), 'host back: the peer\'s words are in the shared note')
        t.expect(!(await textOf(peer)).includes(smark), 'host back: the peer still never shows docs/sharing.md\'s words')

        t.step('a second peer joins')
        const peer2 = await secondPeer(t, peer, link)
        await peer2.waitForTimeout(2000)
        await t.shot(peer2, 'peer2-joined')
        const c2 = { host: await caretsOf(host), peer: await caretsOf(peer), peer2: await caretsOf(peer2), s2: await statusOf(peer2), sh: await statusOf(host) }
        t.log('three: ', JSON.stringify(c2))
        await t.within(host, async () => (await caretsOf(host)).filter((c) => c.visible).length >= 2, 6000, 'the host draws two peers\' carets')
        await t.within(peer2, async () => (await caretsOf(peer2)).filter((c) => c.visible).length >= 2, 6000, 'the second peer draws two carets')
        t.expect(((await textOf(peer2)).includes(hs.trim().slice(0, 20))), 'the second peer sees the host\'s words')
        const p2 = sentence('peer2')
        await typeAt(peer2, peer2.locator('.ezco-mde-body li p').first(), p2)
        await t.within(host, async () => ((await textOf(host)) + (await suggestedTextOf(host))).includes(p2.trim().slice(0, 15)), 6000, 'the host shows the second peer\'s words')
        await t.within(peer, async () => ((await textOf(peer)) + (await suggestedTextOf(peer))).includes(p2.trim().slice(0, 15)), 6000, 'the first peer shows the second peer\'s words')
        await t.shot(peer2, 'peer2-typed')
        await look(t, 'peer2-typed')
        t.log('three after: ', JSON.stringify({ host: await caretsOf(host), peer: await caretsOf(peer), peer2: await caretsOf(peer2), s2: await statusOf(peer2), sh: await statusOf(host), sp: await statusOf(peer) }))

        t.step('the host reloads')
        await host.reload({ waitUntil: 'domcontentloaded' })
        await host.waitForFunction(() => !!window.editor && window.editor.getText().length > 0, null, { timeout: 120_000 })
        await host.waitForTimeout(4000)
        await t.shot(peer2, 'peer2-host-reloaded')
        l = await look(t, 'host-reloaded')
        t.log('host after reload status', l.host.status, 'peer', l.peer.status)
        t.expect(l.peer.textLen > 100, 'host reloaded: the peer keeps the note')
        const pr = sentence('peer-after-reload')
        await typeAt(peer, peer.locator('.ezco-mde-body li p').nth(1), pr)
        await t.within(host, async () => ((await textOf(host)) + (await suggestedTextOf(host))).includes(pr.trim().slice(0, 15)), 10_000, 'host reloaded: the host receives the peer\'s words again')
        await t.within(host, async () => (await caretsOf(host)).some((c) => c.visible), 6000, 'host reloaded: the host draws the peer\'s caret')
        await t.within(peer, async () => (await caretsOf(peer)).some((c) => c.visible), 6000, 'host reloaded: the peer draws the host\'s caret')
        await look(t, 'after-reload-peer-typed')
        await t._close?.()
    },
})


const peerNav = (rights) => ({
    name: `accept-peer-nav-${rights}`,
    tags: ['accept', 'peer-nav'],
    async run(t) {
        const { host, peer } = await sharedPair(t, rights)
        t._host = host; t._peer = peer
        await t.within(peer, async () => (await caretsOf(peer)).some((c) => c.visible) && (await caretsOf(host)).some((c) => c.visible), 10_000, 'both carets drawn')
        const base = await textOf(peer)
        t.step('peer browses its files')
        await peer.locator('.mac-titlebar .cm-toolbar-input').first().click()
        await peer.keyboard.press('Control+KeyA')
        await peer.keyboard.type('/', { delay: 20 })
        await peer.waitForTimeout(800)
        t.log('peer / rows', JSON.stringify((await titleBarOf(peer)).rows))
        await t.shot(peer, 'peer-browse')
        t.step('peer types a new name')
        await peer.keyboard.press('Control+KeyA')
        await peer.keyboard.press('Backspace')
        await peer.keyboard.type('peer-own.md', { delay: 20 })
        await peer.waitForTimeout(800)
        t.log('peer rows', JSON.stringify((await titleBarOf(peer)).rows))
        await t.shot(peer, 'peer-create-rows')
        const rows = (await titleBarOf(peer)).rows
        if (rights === 'comment') {
            // A commenter is offered no command that names a file.
            t.expect(!rows.some((r) => /^(Create new file|Save as|Rename to|Delete)/.test(r.replace(/^\W+/, ''))), 'Can comment: no Create, Save as, Rename or Delete')
            await peer.keyboard.press('Escape')
            return
        }
        await peer.locator('.cm-search-result-label', { hasText: 'Create new file "peer-own.md"' }).first().click()
        for (const ms of [500, 3000]) {
            await peer.waitForTimeout(ms)
            const l = await look(t, `peer-created-${ms}`)
            t.log('peer text head', JSON.stringify((await textOf(peer)).slice(0, 60)))
        }
        t.expect((await textOf(peer)).trim() !== base.trim(), 'the peer, after Create new file, shows a new note, not the shared one')
        t.expect(!(await caretsOf(host)).some((c) => c.visible), 'the peer, in its new note: the host draws no caret of it')
        const pmark = `peerown${Math.random().toString(36).slice(2, 7)}`
        await peer.keyboard.type(pmark, { delay: 20 })
        await peer.waitForTimeout(2000)
        await look(t, 'peer-typed-in-new')
        t.expect(!((await textOf(host)) + (await suggestedTextOf(host))).includes(pmark), 'what the peer typed in its own new note never reaches the host')
        t.step('peer back to the shared note by the title bar')
        await peer.locator('.mac-titlebar .cm-toolbar-input').first().click()
        await peer.keyboard.press('Control+KeyA')
        await peer.keyboard.type('sharing', { delay: 20 })
        await peer.waitForTimeout(800)
        t.log('peer rows for sharing', JSON.stringify((await titleBarOf(peer)).rows))
        await t.shot(peer, 'peer-search-sharing')
        await peer.keyboard.press('Escape')
    },
})

const hostReload = (rights) => ({
    name: `accept-host-reload-${rights}`,
    tags: ['accept', 'reload'],
    timeout: 400_000,
    async run(t) {
        // The host in a context of our own: the suite's host context has an
        // init script that reseeds the demo on every load, reload included.
        const peer = await t.peer()
        const context = await t.newContext()
        const host = await context.newPage()
        await host.goto(`${t.url}?ws`, { waitUntil: 'domcontentloaded' })
        await host.waitForFunction(() => !!window.editor && window.editor.getText().length > 0, null, { timeout: 300_000 })
        await host.waitForTimeout(800)
        t._host = host; t._peer = peer
        const link = await shareNote(host, rights)
        await host.keyboard.press('Escape')
        await joinByToolbar(peer, link)
        await t.within(peer, async () => (await caretsOf(peer)).some((c) => c.visible) && (await caretsOf(host)).some((c) => c.visible), 10_000, 'both carets drawn')
        await t.shot(host, 'host-settled'); await look(t, 'settled')
        const said = sentence('peer')
        await typeAt(peer, peer.locator('.ezco-mde-body li p').first(), said)
        await host.waitForTimeout(1500)
        await t.shot(host, 'host-peer-typed')
        t.step('host reloads')
        await host.reload({ waitUntil: 'domcontentloaded' })
        await host.waitForFunction(() => !!window.editor && window.editor.getText().length > 0, null, { timeout: 120_000 })
        for (const ms of [1000, 5000, 10000]) {
            await host.waitForTimeout(ms)
            await t.shot(host, `host-reloaded-${ms}`)
            await look(t, `host-reloaded-${ms}`)
        }
        t.expect(((await textOf(host)) + (await suggestedTextOf(host))).includes(said.trim().slice(0, 15)), 'the reloaded host still shows what the peer typed before the reload')
        t.expect(!(await caretsOf(peer)).some((c) => c.visible) || /synced/.test((await statusOf(peer)) ?? ''), 'the peer draws no caret of a host that is gone (16 s after)')
        t.step('peer types after the reload')
        const s2 = sentence('peer-after')
        await typeAt(peer, peer.locator('.ezco-mde-body li p').nth(1), s2)
        await t.within(host, async () => ((await textOf(host)) + (await suggestedTextOf(host))).includes(s2.trim().slice(0, 15)), 8000, 'the reloaded host receives the peer\'s words')
        await t.shot(host, 'host-peer-typed-after')
        await look(t, 'peer-typed-after-reload')
        await t.leave(host)
    },
})

/** A fence named by a file of the host's vault, typed into the shared note
 *  (before the share, `when: 'before'`, or live, `'live'`). */
const fence = (rights, when) => ({
    name: `accept-fence-${when}-${rights}`,
    tags: ['accept', 'fence'],
    async run(t) {
        const FILE = 'src/demo/sharing.ts'
        const SECRET = 'memoryVfs, type Transport'
        const host = await t.host()
        t._host = host
        const typeFence = async () => {
            await typeAt(host, host.locator('.ezco-mde-body li p').last(), '')
            await host.keyboard.press('Enter')
            await host.keyboard.press('Enter')
            await host.keyboard.type('```' + FILE, { delay: 30 })
            await host.keyboard.press('Enter')
            await host.waitForTimeout(2500)
            await t.shot(host, 'host-fence-typed')
            t.log('host md tail', JSON.stringify((await markdownOf(host)).slice(-200)))
            t.log('host shows the file', (await host.evaluate((s) => document.querySelector('.ezco-mde-body').innerText.includes(s), SECRET)))
        }
        if (when === 'before') await typeFence()
        const peer = await t.peer()
        t._peer = peer
        const link = await shareNote(host, rights)
        await host.keyboard.press('Escape')
        await joinByToolbar(peer, link)
        await peer.waitForTimeout(2500)
        if (when === 'live') { await typeFence(); await peer.waitForTimeout(2500) }
        const l = await look(t, 'joined')
        const peerSees = await peer.evaluate((s) => document.querySelector('.ezco-mde-body').innerText.includes(s) || (window.editor.storage.markdown.getMarkdown().includes(s)), SECRET)
        t.log('peer md tail', JSON.stringify((await markdownOf(peer)).slice(-200)))
        t.expect(!peerSees, `the peer never sees ${FILE}'s lines (a file it was not given)`)
        const fenceShown = await peer.evaluate((f) => document.querySelector('.ezco-mde-body').innerText.includes(f) || window.editor.storage.markdown.getMarkdown().includes(f), FILE)
        t.log('peer shows the fence (its name)', fenceShown)
        // The peer clicks into the fence and types (edit): what reaches the host's file?
        if (rights === 'edit') {
            const cm = peer.locator('.ezco-mde-body .cm-content').last()
            if (await cm.count()) {
                await cm.click()
                await peer.keyboard.press('Control+End')
                await peer.keyboard.type('// peerinfence', { delay: 20 })
                await peer.waitForTimeout(2000)
                await look(t, 'peer-typed-in-fence')
                const fileNow = await host.evaluate(async (f) => { try { const r = await fetch('/' + f); return (await r.text()).includes('peerinfence') } catch { return null } }, FILE)
                t.log('served file has peer text (dev server, not the vault):', fileNow)
            }
        }
    },
})

/** The global settings file (host), then the peer's own settings file. */
const settingsSides = (rights) => ({
    name: `accept-settings-sides-${rights}`,
    tags: ['accept', '5b'],
    async run(t) {
        const { host, peer, link } = await sharedPair(t, rights)
        t._host = host; t._peer = peer
        await t.within(peer, async () => (await caretsOf(peer)).some((c) => c.visible) && (await caretsOf(host)).some((c) => c.visible), 10_000, 'both carets drawn')
        const said = sentence('peer')
        await typeAt(peer, peer.locator('.ezco-mde-body li p').first(), said)
        await host.waitForTimeout(1000)
        const base = await textOf(peer)
        t.step('host opens the global settings file')
        const label = await openSettingsFile(host, { global: true })
        t.log('host opened', label)
        await host.waitForTimeout(1500)
        const secret = `# globalsecret${Math.random().toString(36).slice(2, 7)}`
        await typeInCode(host, secret)
        await host.waitForTimeout(2000)
        let l = await look(t, 'host-global-typed')
        t.expect((await textOf(peer)) === base, 'host in the global settings: the peer\'s note unchanged')
        t.expect(!(await markdownOf(peer)).includes(secret.slice(2)), 'host in the global settings: nothing of it reaches the peer')
        t.expect(!l.peer.carets.some((c) => c.visible), 'host in the global settings: the peer draws no caret of the host')
        await openFile(host, 'sharing.md')
        await host.waitForTimeout(2000)
        await look(t, 'host-back')
        t.step('peer opens its own settings file')
        const plabel = await openSettingsFile(peer)
        t.log('peer opened', plabel)
        await peer.waitForTimeout(1500)
        const psecret = `# peersecret${Math.random().toString(36).slice(2, 7)}`
        await typeInCode(peer, psecret)
        await peer.waitForTimeout(2000)
        l = await look(t, 'peer-in-settings')
        t.expect(!l.host.carets.some((c) => c.visible), 'peer in its settings: the host draws no caret of the peer')
        t.expect(!(await markdownOf(host)).includes(psecret.slice(2)), 'peer in its settings: nothing of it reaches the host')
        t.step('host types while the peer is in its settings')
        const hs = sentence('host')
        await typeAt(host, host.locator('.ezco-mde-body li p').nth(1), hs)
        await host.waitForTimeout(1500)
        await look(t, 'host-typed-peer-in-settings')
        t.step('peer comes back (title bar search, else the link again)')
        await peer.locator('.mac-titlebar .cm-toolbar-input').first().click()
        await peer.keyboard.press('Control+KeyA')
        await peer.keyboard.type('sharing', { delay: 20 })
        await peer.waitForTimeout(800)
        const rows = (await titleBarOf(peer)).rows
        t.log('peer rows for sharing', JSON.stringify(rows))
        await t.shot(peer, 'peer-search-sharing')
        const found = peer.locator('.cm-search-result-label', { hasText: /^sharing\.md/ })
        if (await found.count()) { await found.first().click(); t.log('peer back by the search') }
        else {
            t.expect(false, 'the peer finds the shared note by name in its title bar to go back')
            await peer.keyboard.press('Escape')
            await joinByToolbar(peer, link)
            t.log('peer back by pasting the link again')
        }
        await t.within(peer, async () => (await textOf(peer)).includes(hs.trim().slice(0, 15)), 8000, 'the peer, back, shows what the host typed meanwhile')
        await t.within(host, async () => (await caretsOf(host)).some((c) => c.visible), 8000, 'the host draws the peer\'s caret again')
        await t.within(peer, async () => (await caretsOf(peer)).some((c) => c.visible), 8000, 'the peer draws the host\'s caret again')
        l = await look(t, 'peer-back')
        t.expect(((await textOf(host)) + (await suggestedTextOf(host))).includes(said.trim().slice(0, 15)), 'peer back: its earlier suggestion still on the host')
        t.expect(((await textOf(peer)) + (await suggestedTextOf(peer))).includes(said.trim().slice(0, 15)), 'peer back: its earlier words still on the peer')
    },
})

export const scenarios = [boundary('comment'), boundary('edit'), caretFollows('comment'), caretFollows('edit'), neighbours('comment'), neighbours('edit'), peerNav('comment'), peerNav('edit'), hostReload('comment'), hostReload('edit'), fence('comment', 'before'), fence('edit', 'before'), fence('edit', 'live'), settingsSides('comment'), settingsSides('edit')]
