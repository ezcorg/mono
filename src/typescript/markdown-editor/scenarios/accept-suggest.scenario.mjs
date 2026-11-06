// SPDX-License-Identifier: AGPL-3.0-only
// ==============================================================================
// Mission 5, stream suggest: suggestions, live files, presence, one matrix
// ==============================================================================
//
// The maintainer's reports, each reproduced as he did it (a whole-vault
// share with suggest rights, in `?peer`, two editors in one page, and in two
// browsers on `?ws` / `?join&ws`), then verified.
// docs/agent-2026-10-26/m5-suggest.md has the record.
//
// Every wait is on exposed state (lib.mjs: `idle`, `settled`, `drawn`, the
// test surface's `live`), never a sleep.

import { clickOn, drawn, fileOpen, focusedFieldAnswered, idle, joinByToolbar, openPalette, pasteText, ready, stateOf, statusOf, textOf, typeAt, typeKeys, waitFor } from './lib.mjs'
import { commentWithKey } from './accept-comments.scenario.mjs'

// ------------------------------------------------------------------------------
// Two sides, in two browsers or in one page
// ------------------------------------------------------------------------------
//
// A side is a page and the part of it that is one person's window: in two
// browsers each page is one; in `?peer` both windows are one page's, and the
// lib's helpers (which read `window.editor`) are pointed at the side's
// editor before it acts (`look`).

const fresh = () => Math.random().toString(36).slice(2, 7)

const SCOPE_DOWN = { note: 0, linked: 1, vault: 2 }
const RIGHTS_DOWN = { read: 0, comment: 1, edit: 2 }

/** The `?peer` page's windows, the page's own first. */
const windows = (page) => page.locator('.dev-panes > .mac-window')

/** A side of a pair: `page`, its window (`root`), `look()` before acting. */
const sideOf = (page, i = null) => ({
    page,
    root: i === null ? page.locator('body') : windows(page).nth(i),
    look: () => (i === null ? Promise.resolve() : page.evaluate((n) => (window.editor = window.editors[n]), i)),
    name: i === null ? null : ['page', 'peer'][i],
})

/** The palette's command `name` in `side`'s editor. */
async function command(side, name) {
    await side.look()
    const page = side.page
    // The palette's key is the note's: the side's note focused first.
    const focused = () => page.evaluate(() => document.activeElement === window.editor.view.dom)
    if (!(await focused())) {
        await clickOn(page, side.root.locator('.ezco-mde-body h1').first())
        await waitFor(page, focused, 3000, 'the note to take the focus')
    }
    await openPalette(page)
    await typeKeys(page, name)
    await waitFor(page, () => page.evaluate((n) => [...document.querySelectorAll('.cm-search-result-label')].some((row) => row.textContent?.includes(n) && row.getBoundingClientRect().height > 0), name), 5000, `the palette row "${name}"`)
    await page.keyboard.press('Enter')
}

/** "Share this note…" with a scope (`note`, `linked`, `vault`) and rights:
 *  ↓ in *What*, Tab, ↓ in *Who may*, Enter; the link read off the dialog's
 *  selected field, the dialog closed. */
async function shareWith(t, side, scope, rights) {
    await command(side, 'Share this note')
    const page = side.page
    await page.locator('.ezco-mde-share-dialog').waitFor({ timeout: 5000 })
    await waitFor(page, () => page.evaluate(() => !!document.activeElement?.closest('.ezco-mde-share-dialog')), 3000, 'the share dialog to take the focus')
    for (let i = 0; i < SCOPE_DOWN[scope]; i++) await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Tab')
    for (let i = 0; i < RIGHTS_DOWN[rights]; i++) await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    const t0 = Date.now()
    // The whole vault is the demo's snapshot (hundreds of files): the share
    // takes its time (SESSION.md).
    const link = await waitFor(page, () => page.evaluate(() => {
        const field = document.querySelector('.ezco-mde-share-link')
        if (!field || document.activeElement !== field) return null
        return field.value.slice(field.selectionStart ?? 0, field.selectionEnd ?? 0) || null
    }), 90_000, 'the share link, selected in the dialog')
    t.log(`share made in ${Date.now() - t0} ms`)
    await idle(page, 30_000)
    await page.keyboard.press('Escape')
    return link
}

/**
 * The title bar's list put away after a join: it stays open over the note
 * once the link's note is shown, the field still holding the link, and
 * takes the presses meant for the note under it (SESSION.md). Escape in
 * the field, as a person does.
 */
async function closeTitleBarList(side) {
    await side.look()
    const page = side.page
    const open = () => side.root.evaluate((root) => [...root.querySelectorAll('.mac-titlebar .cm-search-results > *')].some((row) => row.getBoundingClientRect().height > 0))
    if (!(await open())) return
    await side.root.locator('.mac-titlebar .cm-toolbar-input').first().click()
    await page.keyboard.press('Escape')
    await waitFor(page, async () => !(await open()), 5000, 'the title bar’s list to close')
}

/** Live, the live document in. */
async function liveOn(t, side) {
    await side.look()
    await t.within(side.page, () => side.page.evaluate(() => window.editor?.storage.liveSession?.session?.ready === true), 20_000, 'the live document')
    if (!side.name) await t.within(side.page, async () => /\blive\b/.test((await statusOf(side.page)) ?? ''), 20_000, 'the status to say live')
}

/**
 * The host shares the whole vault for comments and suggestions, the peer
 * joins by its title bar, both live: in two browsers, or (`inPage`) in
 * `?peer`. Returns `{ host, peer, settled, shots }`.
 */
async function vaultPair(t, { inPage = false, scope = 'vault' } = {}) {
    if (!inPage) {
        const host = sideOf(await t.host())
        const peer = sideOf(await t.peer())
        t.step(`host shares ${scope === 'vault' ? 'the whole vault' : 'the note'}, comment and suggest`)
        const link = await shareWith(t, host, scope, 'comment')
        t.step('peer joins by the title bar')
        // (The whole vault takes its time to arrive, Firefox under load
        // past 30 s: SESSION.md.)
        await joinByToolbar(peer.page, link, { timeout: scope === 'vault' ? 90_000 : 30_000 })
        await closeTitleBarList(peer)
        for (const side of [host, peer]) await liveOn(t, side)
        const settled = () => t.settled([host.page, peer.page], 20_000)
        await settled()
        return { host, peer, settled, shots: (name) => t.shots(name) }
    }
    const context = await t.newContext()
    await context.addInitScript(() => localStorage.removeItem('ezco-demo-seeds'))
    const page = await context.newPage()
    await page.setViewportSize({ width: 1600, height: 900 })
    await page.goto(t.address('?peer'), { waitUntil: 'domcontentloaded' })
    await ready(page, { withText: true })
    await waitFor(page, () => page.evaluate(() => (window.editors ?? []).length === 2), 10_000, 'the peer made')
    const host = sideOf(page, 0)
    const peer = sideOf(page, 1)
    t.step('the page shares the whole vault, comment and suggest')
    const link = await shareWith(t, host, 'vault', 'comment')
    t.step('the link pasted into the peer window’s title bar')
    await peer.look()
    await peer.root.locator('.mac-titlebar .cm-toolbar-input').first().click()
    await pasteText(page, link)
    await waitFor(page, () => page.evaluate(() => [...document.querySelectorAll('.cm-search-results .cm-search-result.selected, .cm-search-results [aria-selected="true"]')].some((row) => /Open share link/.test(row.textContent ?? ''))), 5000, 'the "Open share link" prompt, selected')
    await page.keyboard.press('Enter')
    await waitFor(page, async () => (await textOf(page)).trim().length > 0, 60_000, 'the shared note to open in the peer')
    await closeTitleBarList(peer)
    for (const side of [host, peer]) await liveOn(t, side)
    const settled = async (ms = 20_000) => {
        let last = null
        try {
            await waitFor(page, async () => {
                const states = await page.evaluate(() => window.editors.map((e) => e.storage.testing.state()))
                last = states.map((s) => ({ busy: s.busy, live: s.live?.on, ready: s.live?.ready, changes: s.live?.changes }))
                // As lib.mjs's `settled`: a side not live (away on another
                // file) is not compared.
                const live = states.filter((s) => s.live?.on)
                return states.every((s) => !s.busy.length) && live.every((s) => s.live.ready && s.live.changes === live[0].live.changes)
            }, ms, 'the two editors in step')
        } catch (error) {
            t.expect(false, `${error.message}: ${JSON.stringify(last)}`)
        }
    }
    await settled()
    let n = 0
    const shots = async (name) => {
        if (!t.acceptance) return
        n++
        await page.screenshot({ path: `${t.dir}/${String(n).padStart(2, '0')}-page-${name}.png` })
    }
    return { host, peer, settled, shots }
}

/** A file opened in `side` by its title bar's search (the joiner's share
 *  is still replicating the whole vault: its search can take seconds). */
async function openIn(side, name) {
    await side.look()
    const page = side.page
    await side.root.locator('.mac-titlebar .cm-toolbar-input').first().click()
    await page.keyboard.press('Control+KeyA')
    await typeKeys(page, name)
    await waitFor(page, () => page.evaluate((n) => [...document.querySelectorAll('.cm-search-result-label')].some((row) => row.textContent?.includes(n) && row.getBoundingClientRect().height > 0), name), 30_000, `a row for ${name}`)
    await page.keyboard.press('Enter')
    await fileOpen(page, name, 20_000)
}

/** What `side` shows of the suggestions in its note: the drawn insertions'
 *  and deletions' text (a peer's, or one's own struck), one's own pending
 *  text, the controls (a contributor's ✓/×, a suggester's ×). */
async function drawnOf(side) {
    await side.look()
    return side.page.evaluate(() => {
        const textOfEl = (el) => {
            const copy = el.cloneNode(true)
            copy.querySelectorAll('.ezco-mde-suggestion-controls, .ezco-mde-suggestion-withdraw, .ezco-mde-presence').forEach((c) => c.remove())
            return copy.textContent
        }
        const body = window.editor.view.dom
        // Adjacent pieces of one mark (ProseMirror splits an inline
        // decoration per text node, a peer's caret between) read as one.
        const joined = (selector) => {
            const out = []
            let last = null
            for (const el of body.querySelectorAll(selector)) {
                let between = last ? last.nextSibling : null
                while (between && between !== el && between.nodeType === 1 && between.matches('.ezco-mde-presence, .ProseMirror-widget:not([data-suggestion])')) between = between.nextSibling
                if (last && between === el) out[out.length - 1] += textOfEl(el)
                else out.push(textOfEl(el))
                last = el
            }
            return out
        }
        return {
            ins: joined('.ezco-mde-suggestion-ins'),
            del: joined('.ezco-mde-suggestion-del'),
            pending: joined('.ezco-mde-suggestion-pending'),
            accept: body.querySelectorAll('.ezco-mde-suggestion-controls .is-accept').length,
            withdraw: body.querySelectorAll('.ezco-mde-suggestion-withdraw .is-withdraw').length,
        }
    })
}

/** How often `words` stand in the side's note text. */
async function countIn(side, words) {
    await side.look()
    return (await textOf(side.page)).split(words).length - 1
}

/** The sharing note's list items' paragraphs, in `side`. */
const itemText = (side, n) => side.root.locator('.ezco-mde-body ol > li p').nth(n)

/** Type `text` at the end of item `n`'s paragraph, in `side`. */
async function typeInItem(side, n, text) {
    await side.look()
    await typeAt(side.page, itemText(side, n), text)
}

/** Both sides show the peer's pending suggestions `words` (and nothing
 *  else): the peer's own words in its note once each, marked pending, a ×
 *  for each; the host's as insertions with their ✓/×, not in its note. */
async function bothShow(t, pair, words, why) {
    const peer = await drawnOf(pair.peer)
    const host = await drawnOf(pair.host)
    t.log(`${why}: peer ${JSON.stringify(peer)} host ${JSON.stringify(host)}`)
    t.eq(peer.pending, words, `${why}: the peer’s own words marked pending, once`)
    t.eq(peer.ins, [], `${why}: nothing drawn beside the peer’s note as someone else’s`)
    for (const each of words) t.eq(await countIn(pair.peer, each.trim()), 1, `${why}: “${each.trim()}” once in the peer’s note`)
    t.eq(peer.withdraw, words.length, `${why}: a × to withdraw each`)
    t.eq(host.ins, words, `${why}: the host shows each suggestion once`)
    for (const each of words) t.eq(await countIn(pair.host, each.trim()), 0, `${why}: “${each.trim()}” not in the host’s note`)
    t.eq(host.accept, words.length, `${why}: a ✓ for each on the host`)
}

/** The two sides agree on the peer's pending suggestions, whatever they
 *  are: the peer's pending pieces are the host's insertions, each once,
 *  with as many × as ✓. Their text, for more checks. */
async function mirrored(t, pair, why) {
    const peer = await drawnOf(pair.peer)
    const host = await drawnOf(pair.host)
    t.log(`${why}: peer ${JSON.stringify(peer)} host ${JSON.stringify(host)}`)
    t.eq(peer.ins, [], `${why}: nothing drawn beside the peer’s note as someone else’s`)
    t.eq(host.ins, peer.pending, `${why}: the host shows the peer’s pending words as the peer does`)
    t.eq(host.del, peer.del, `${why}: and its deletions`)
    t.eq(peer.withdraw, peer.pending.length, `${why}: a × for each on the peer`)
    t.eq(host.accept, host.ins.length, `${why}: a ✓ for each on the host`)
    for (const each of peer.pending) {
        if (each.trim().length < 3) continue
        t.eq(await countIn(pair.peer, each.trim()), 1, `${why}: “${each.trim()}” once in the peer’s note`)
        t.eq(await countIn(pair.host, each.trim()), 0, `${why}: “${each.trim()}” not in the host’s note`)
    }
    return { peer, host }
}

// ------------------------------------------------------------------------------
// Item 1: a suggester leaves the note and comes back
// ------------------------------------------------------------------------------

const leaveAndReturn = (inPage) => ({
    name: `suggest-1-leave-and-return-${inPage ? 'peer-page' : 'two-browsers'}`,
    tags: ['suggest', 'live', ...(inPage ? ['peer'] : [])],
    timeout: 180_000,
    async run(t) {
        const pair = await vaultPair(t, { inPage })
        const words = ` suggested ${fresh()}`
        t.step('the peer suggests at the end of the second item')
        await typeInItem(pair.peer, 1, words)
        await pair.settled()
        await bothShow(t, pair, [words], 'typed')
        await pair.shots('typed')
        t.step('the peer opens another file and comes back')
        await openIn(pair.peer, 'test.md')
        await pair.settled()
        await openIn(pair.peer, 'sharing.md')
        await liveOn(t, pair.peer)
        await pair.settled()
        await bothShow(t, pair, [words], 'back')
        await pair.shots('back')
        t.step('the peer types on, then takes back four characters')
        const more = ` more ${fresh()}`
        await typeInItem(pair.peer, 1, more)
        for (let i = 0; i < 4; i++) await pair.peer.page.keyboard.press('Backspace')
        await drawn(pair.peer.page)
        await pair.settled()
        const { peer } = await mirrored(t, pair, 'typed on')
        t.expect(peer.pending.join('').includes(words.trim()) && peer.pending.join('').includes(more.trim().slice(0, -4)), 'typed on: both pieces pending, less the four characters')
        t.expect(!peer.pending.join('').includes(more.trim()), 'typed on: the four characters gone')
        await pair.shots('typed-on')
    },
})

/** The peer's text of the note (the host's view of it must not change). */
const noteText = async (side) => {
    await side.look()
    return textOf(side.page)
}

const withdraw = {
    name: 'suggest-1-withdraw-one-several-all',
    tags: ['suggest', 'live'],
    timeout: 180_000,
    async run(t) {
        // The note alone (the whole vault is item 1's own setup, above:
        // a share of it takes tens of seconds on a loaded machine).
        const pair = await vaultPair(t, { scope: 'note' })
        const original = await noteText(pair.peer)
        const [a, b, c] = ['alpha', 'bravo', 'charlie'].map((w) => ` ${w} ${fresh()}`)
        t.step('the peer suggests at the end of three items')
        await typeInItem(pair.peer, 0, a)
        await typeInItem(pair.peer, 1, c)
        await typeInItem(pair.peer, 2, b)
        await pair.settled()
        await bothShow(t, pair, [a, c, b], 'three')
        await pair.shots('three')

        t.step('one: the × of the first')
        await clickOn(pair.peer.page, pair.peer.root.locator('.ezco-mde-body .ezco-mde-suggestion-withdraw .is-withdraw').first())
        await pair.settled()
        await bothShow(t, pair, [c, b], 'one withdrawn')
        t.eq(await countIn(pair.peer, a.trim()), 0, 'the first gone from the peer’s note')
        await pair.shots('one-withdrawn')

        t.step('several: the selection over the second, Withdraw selected suggestions')
        await typeInItem(pair.peer, 1, '')
        await pair.peer.page.keyboard.press('Shift+Home')
        await drawn(pair.peer.page)
        await command(pair.peer, 'Withdraw selected suggestions')
        await pair.settled()
        await bothShow(t, pair, [b], 'selected withdrawn')
        await pair.shots('selected-withdrawn')

        t.step('all, by the control: one more, then the “all” glyph beside a ×')
        const f = ` foxtrot ${fresh()}`
        await typeInItem(pair.peer, 0, f)
        await pair.settled()
        await bothShow(t, pair, [f, b], 'two again')
        await clickOn(pair.peer.page, pair.peer.root.locator('.ezco-mde-body .ezco-mde-suggestion-withdraw .is-withdraw-all').first())
        await pair.settled()
        await bothShow(t, pair, [], 'all withdrawn by the control')
        await pair.shots('all-by-control')

        t.step('all, by the palette: Withdraw all my suggestions')
        const g = ` golf ${fresh()}`
        await typeInItem(pair.peer, 2, g)
        await pair.settled()
        await bothShow(t, pair, [g], 'one again')
        await command(pair.peer, 'Withdraw all my suggestions')
        await pair.settled()
        await bothShow(t, pair, [], 'all withdrawn')
        t.eq(await noteText(pair.peer), original, 'the peer’s note as it was')
        await pair.shots('all-withdrawn')

        t.step('by hand: two suggestions, the first deleted with Backspace')
        const [d, e] = ['delta', 'echo'].map((w) => ` ${w} ${fresh()}`)
        await typeInItem(pair.peer, 0, d)
        await typeInItem(pair.peer, 2, e)
        await pair.settled()
        await typeInItem(pair.peer, 0, '')
        for (let i = 0; i < d.length; i++) await pair.peer.page.keyboard.press('Backspace')
        await drawn(pair.peer.page)
        await pair.settled()
        await bothShow(t, pair, [e], 'deleted by hand')
        t.eq((await drawnOf(pair.host)).del, [], 'deleted by hand: nothing struck on the host')
        await pair.shots('by-hand')

        t.step('the peer reloads its page: the same')
        await pair.peer.page.reload({ waitUntil: 'domcontentloaded' })
        await ready(pair.peer.page, { withText: true, timeout: 30_000 })
        await liveOn(t, pair.peer)
        if (!(await pair.settled())) {
            for (const side of [pair.host, pair.peer]) {
                const live = (await stateOf(side.page)).live
                t.log(`${side === pair.host ? 'host' : 'peer'}: changes ${live?.changes} waiting ${live?.waiting} suggestions ${JSON.stringify(live?.suggestions)} beats ${live?.beats}`)
            }
        }
        await bothShow(t, pair, [e], 'reloaded')
        await pair.shots('reloaded')
    },
}

// ------------------------------------------------------------------------------
// Item 2: the author embeds a file while live
// ------------------------------------------------------------------------------

/** A new paragraph under the sharing note's list, in `side`: the end of the
 *  last item, Enter twice. */
async function paragraphUnderList(side) {
    await typeInItem(side, 2, '')
    await side.page.keyboard.press('Enter')
    await drawn(side.page)
    await side.page.keyboard.press('Enter')
    await drawn(side.page)
}

/** The fence naming `file` in `side`'s note: its text in the document, and
 *  as its window draws it. */
async function fenceOf(side, file) {
    await side.look()
    return side.page.evaluate((name) => {
        let text = null
        window.editor.state.doc.descendants((node) => {
            if (node.type.name === 'ezcodeBlock' && node.attrs.file === name) text = node.textContent
        })
        const win = [...window.editor.view.dom.querySelectorAll('.cm-editor[data-fence]')].find((el) => el.querySelector('.cm-toolbar-input')?.value?.endsWith(name))
        // The lines' text, without another person's caret and tag drawn in them.
        const lineText = (line) => {
            const copy = line.cloneNode(true)
            copy.querySelectorAll('[class*="peer"], [class*="presence"]').forEach((el) => el.remove())
            return copy.textContent
        }
        const drawnText = win ? [...win.querySelectorAll('.cm-content .cm-line')].map(lineText).join('\n') : null
        return { text, drawn: drawnText }
    }, file)
}

/** A file of the side's vault (the editor's files), as text. */
async function vaultFile(side, path) {
    await side.look()
    return side.page.evaluate((p) => window.editor.storage.share.options.vault.fs.readFile(p).catch(() => null), path)
}

const embedLive = (inPage) => ({
    name: `suggest-2-embed-a-file-live-${inPage ? 'peer-page' : 'two-browsers'}`,
    tags: ['suggest', 'live', 'files', ...(inPage ? ['peer'] : [])],
    timeout: 180_000,
    async run(t) {
        const pair = await vaultPair(t, { inPage })
        const file = 'example.ts'
        const content = await vaultFile(pair.host, file)
        t.expect(!!content, `${file} in the host’s vault`)
        t.step(`the host opens a fence under the list with ~~~ and names ${file} in its field`)
        await paragraphUnderList(pair.host)
        await typeKeys(pair.host.page, '~~~')
        await t.within(pair.host.page, () => pair.host.page.evaluate(() => !!document.activeElement?.classList.contains('cm-toolbar-input') && !!document.activeElement.closest('.cm-editor[data-fence]')), 5000, 'the fence’s field to take the focus')
        await typeKeys(pair.host.page, file)
        await focusedFieldAnswered(pair.host.page)
        await pair.host.page.keyboard.press('Enter')
        await drawn(pair.host.page)
        await pair.settled()
        const host = await fenceOf(pair.host, file)
        const peer = await fenceOf(pair.peer, file)
        t.log(`host ${JSON.stringify(host).slice(0, 200)} peer ${JSON.stringify(peer).slice(0, 200)}`)
        t.eq(host.text?.trim(), content?.trim(), 'the host’s fence holds the file')
        t.eq(host.drawn?.trim(), content?.trim(), 'and draws it')
        t.eq(peer.text?.trim(), content?.trim(), 'the peer’s fence holds it too')
        t.eq(peer.drawn?.trim(), content?.trim(), 'and draws it')
        await pair.shots('embedded')
    },
})

// ------------------------------------------------------------------------------
// Item 3: the controls at the end of a run of changes
// ------------------------------------------------------------------------------

/** The host's suggestion controls: where each stands (the block it is in:
 *  a list item's text, a paragraph, a code window), and its buttons. */
async function controlsOf(side) {
    await side.look()
    return side.page.evaluate(() => [...window.editor.view.dom.querySelectorAll('.ezco-mde-suggestion-controls')].filter((c) => c.querySelector('.is-accept')).map((c) => {
        const where = c.closest('.cm-editor[data-fence]') ? 'code' : c.closest('li') ? 'item' : c.closest('p') ? 'paragraph' : 'other'
        const r = c.getBoundingClientRect()
        return { where, top: Math.round(r.top), accept: c.querySelector('.is-accept')?.getAttribute('title') }
    }))
}

/** The suggestion pieces outlined now (by computed style: the outline is
 *  a sheet's), their text. */
const outlinedOf = async (side) => {
    await side.look()
    return side.page.evaluate(() => [...window.editor.view.dom.querySelectorAll('.ezco-mde-suggestion-ins, .ezco-mde-suggestion-del, .cm-suggestion-ins, .cm-suggestion-line-ins, .ezco-mde-suggestion-fence')].filter((el) => getComputedStyle(el).outlineStyle === 'solid').map((el) => el.textContent.trim().slice(0, 40)))
}

const runEnd = {
    name: 'suggest-3-controls-at-the-run-end',
    tags: ['suggest', 'live'],
    timeout: 180_000,
    async run(t) {
        const pair = await vaultPair(t, { scope: 'note' })
        const word = ` gamma ${fresh()}`
        const code = `const kept = '${fresh()}'`
        t.step('the peer adds a word to the last item, then a fence under the list')
        await typeInItem(pair.peer, 2, word)
        await pair.settled()
        await paragraphUnderList(pair.peer)
        await typeKeys(pair.peer.page, '```')
        await t.within(pair.peer.page, () => pair.peer.page.evaluate(() => !!document.activeElement?.closest('.cm-editor[data-fence]')), 5000, 'the fence’s field')
        // Named for a new file (a commenter proposes it), as
        // accept-files-collab's `nameAndType`.
        const name = `kept-${fresh()}.js`
        await typeKeys(pair.peer.page, name)
        await t.within(pair.peer.page, () => pair.peer.page.evaluate((n) => [...document.querySelectorAll('.cm-search-result-label')].some((row) => row.textContent.includes(`"${n}"`) || row.textContent.trim() === n), name), 10_000, `the dropdown to offer ${name}`)
        await pair.peer.page.keyboard.press('Enter')
        const inCode = () => pair.peer.page.evaluate(() => !!document.activeElement?.classList.contains('cm-content'))
        if (!(await waitFor(pair.peer.page, inCode, 3000, 'the caret in the code').catch(() => false))) await pair.peer.page.keyboard.press('ArrowDown')
        await t.within(pair.peer.page, inCode, 5000, 'the caret in the code')
        await typeKeys(pair.peer.page, code)
        await drawn(pair.peer.page)
        await pair.settled()
        const controls = await controlsOf(pair.host)
        t.log('host controls', JSON.stringify(controls))
        await pair.shots('two-pieces')
        t.eq(controls.length, 1, 'one control for the run (the word and the fence after it)')
        t.eq(controls.at(-1)?.where, 'code', 'at the run’s end: the fence’s')
        t.step('item 4: the suggested words in a colour of their own, not the comments’ amber')
        for (const side of [pair.host, pair.peer]) {
            const colours = await side.page.evaluate(() => {
                const resolve = (value) => {
                    const probe = document.createElement('span')
                    probe.style.color = value
                    window.editor.view.dom.closest('.ezco-mde').append(probe)
                    const out = getComputedStyle(probe).color
                    probe.remove()
                    return out
                }
                const piece = window.editor.view.dom.querySelector('.ezco-mde-suggestion-ins, .ezco-mde-suggestion-pending')
                return { line: piece ? getComputedStyle(piece).borderBottomColor : null, comment: resolve('var(--ezco-mde-comment-color)'), suggestion: resolve('var(--ezco-mde-suggestion-color)') }
            })
            t.log('colours', JSON.stringify(colours))
            t.eq(colours.line, colours.suggestion, `${side === pair.host ? 'host' : 'peer'}: the suggested words underlined in the suggestions’ colour`)
            t.expect(colours.suggestion !== colours.comment, `${side === pair.host ? 'host' : 'peer'}: which is not the comments’ colour`)
        }
        t.step('pointed at, ✓ outlines what it takes: the word and the fence')
        const accept = pair.host.root.locator('.ezco-mde-body .ezco-mde-suggestion-controls .is-accept').last()
        await accept.hover()
        await drawn(pair.host.page)
        const outlined = await outlinedOf(pair.host)
        t.log('outlined', JSON.stringify(outlined))
        t.expect(outlined.some((text) => text.includes(word.trim())), 'the word outlined')
        t.expect(outlined.some((text) => text.includes(code.slice(0, 10))), 'the fence outlined')
        await pair.shots('pointed')
        t.step('✓: both in the note')
        await clickOn(pair.host.page, accept)
        // (✓ looks the proposed file up first: the acceptance is a moment
        // after the press.)
        const md = () => pair.host.page.evaluate(() => window.editor.storage.markdown.getMarkdown())
        await t.within(pair.host.page, async () => (await md()).includes(word.trim()), 10_000, 'the word accepted')
        await t.within(pair.host.page, async () => (await md()).includes(code), 10_000, 'the fence accepted')
        await pair.settled()
        t.eq((await controlsOf(pair.host)).length, 0, 'no control left')
    },
}

// ------------------------------------------------------------------------------
// Item 5: a peer's caret tag above a code window
// ------------------------------------------------------------------------------

/** Each of the others' caret tags in `side`'s note (prose `.ezco-mde-presence`
 *  and codeblock's `.cm-peer-caret`): whether the tag is what the page
 *  draws at its middle and at its top edge (`elementFromPoint`), and what
 *  is drawn there instead. */
async function tagsOf(side) {
    await side.look()
    return side.page.evaluate(() => [...window.editor.view.dom.querySelectorAll('.ezco-mde-presence-name, .cm-peer-caret-name')].map((tag) => {
        tag.scrollIntoView({ block: 'center' })
        const r = tag.getBoundingClientRect()
        // The tag takes no pointer (a click goes through it): hit-tested
        // as if it did, for the reading only.
        const at = (x, y) => {
            const was = tag.style.pointerEvents
            tag.style.pointerEvents = 'auto'
            const hit = document.elementFromPoint(x, y)
            tag.style.pointerEvents = was
            return { mine: !!hit && (hit === tag || tag.contains(hit)), hit: hit ? `${hit.tagName}.${String(hit.className?.baseVal ?? hit.className).split(' ')[0]}` : null }
        }
        return { kind: tag.classList.contains('cm-peer-caret-name') ? 'code' : 'prose', text: tag.textContent, height: Math.round(r.height), middle: at(r.left + r.width / 2, r.top + r.height / 2), top: at(r.left + r.width / 2, r.top + 1) }
    }))
}

/**
 * A fence in the sharing note's list, made by `side` (a contributor): a
 * new item after the second, ``` in it (the fence goes into that item,
 * codeblock's list case, and the third item's first line stands close
 * under the window), named for a new file, two lines of code.
 */
async function fenceInItem(t, side) {
    await typeInItem(side, 1, '')
    await side.page.keyboard.press('Enter')
    await drawn(side.page)
    await typeKeys(side.page, '```')
    await t.within(side.page, () => side.page.evaluate(() => !!document.activeElement?.closest('.cm-editor[data-fence]')), 5000, 'the fence’s field')
    const name = `tag-${fresh()}.js`
    await typeKeys(side.page, name)
    await t.within(side.page, () => side.page.evaluate((n) => [...document.querySelectorAll('.cm-search-result-label')].some((row) => row.textContent.includes(`"${n}"`) || row.textContent.trim() === n), name), 10_000, `the dropdown to offer ${name}`)
    await side.page.keyboard.press('Enter')
    const inCode = () => side.page.evaluate(() => !!document.activeElement?.classList.contains('cm-content'))
    if (!(await waitFor(side.page, inCode, 3000, 'the caret in the code').catch(() => false))) await side.page.keyboard.press('ArrowDown')
    await t.within(side.page, inCode, 5000, 'the caret in the code')
    await typeKeys(side.page, `let first = 1`)
    await side.page.keyboard.press('Enter')
    await typeKeys(side.page, `let second = 2`)
}

/** What `side`'s code windows draw of suggestions: the proposed text
 *  (`cm-suggestion-ins`), the struck (`cm-suggestion-del`), whole lines
 *  proposed, a suggester's × in the code. */
async function codeDrawnOf(side) {
    await side.look()
    return side.page.evaluate(() => {
        const body = window.editor.view.dom
        const texts = (selector) => [...body.querySelectorAll(`.cm-editor[data-fence] ${selector}`)].map((el) => el.textContent)
        return {
            ins: texts('.cm-suggestion-ins'),
            del: texts('.cm-suggestion-del'),
            lines: body.querySelectorAll('.cm-editor[data-fence] .cm-suggestion-line-ins').length,
            withdraw: body.querySelectorAll('.cm-editor[data-fence] .is-withdraw').length,
            accept: body.querySelectorAll('.cm-editor[data-fence] .is-accept').length,
        }
    })
}

const ownCode = {
    name: 'suggest-1-own-code-marked',
    tags: ['suggest', 'live', 'files'],
    timeout: 120_000,
    async run(t) {
        const pair = await vaultPair(t, { scope: 'note' })
        t.step('the host makes a fence (it may edit)')
        await fenceInItem(t, pair.host)
        await pair.settled()
        t.step('the peer types at the end of the code’s first line, and takes back a word of the host’s')
        await pair.peer.look()
        await clickOn(pair.peer.page, pair.peer.root.locator('.cm-editor[data-fence] .cm-line').first())
        await pair.peer.page.keyboard.press('End')
        const words = ` // ${fresh()}`
        await typeKeys(pair.peer.page, words)
        await pair.peer.page.keyboard.press('ArrowDown')
        await pair.peer.page.keyboard.press('End')
        for (let i = 0; i < 2; i++) await pair.peer.page.keyboard.press('Backspace')
        await drawn(pair.peer.page)
        await pair.settled()
        const peer = await codeDrawnOf(pair.peer)
        const host = await codeDrawnOf(pair.host)
        t.log(`peer ${JSON.stringify(peer)} host ${JSON.stringify(host)}`)
        t.expect(peer.ins.join('').includes(words.trim()), 'the peer’s own words in the code, marked as proposed')
        t.expect(peer.del.join('').includes('2'), 'what the peer took out, struck where it stood')
        // Two stretches (the host's "let second =" between them): a × each.
        t.eq(peer.withdraw, 2, 'a × for each of her stretches, in the code')
        t.eq(host.accept, 2, 'a ✓ for each on the host')
        t.expect(host.ins.join('').includes(words.trim()), 'the host shows her words proposed')
        t.expect(host.del.join('').includes('2'), 'and what she takes out struck')
        await t.shots('own-code')
        t.step('the double-× withdraws both: the code as the host wrote it, on both sides')
        await clickOn(pair.peer.page, pair.peer.root.locator('.cm-editor[data-fence] .is-withdraw-all').first())
        await pair.settled()
        for (const side of [pair.host, pair.peer]) {
            const fence = await side.page.evaluate(() => {
                let text = null
                window.editor.state.doc.descendants((node) => {
                    if (node.type.name === 'ezcodeBlock' && node.attrs.file?.startsWith('tag-')) text = node.textContent
                })
                return text
            })
            t.eq(fence, 'let first = 1\nlet second = 2', `${side === pair.host ? 'host' : 'peer'}: the code as it was`)
            const drawnNow = await codeDrawnOf(side)
            t.eq([drawnNow.ins.length, drawnNow.del.length], [0, 0], `${side === pair.host ? 'host' : 'peer'}: nothing proposed in the code`)
        }
    },
}

const tagsOverCode = {
    name: 'suggest-5-caret-tag-over-a-code-window',
    tags: ['suggest', 'live', 'presence'],
    timeout: 120_000,
    async run(t) {
        // Edit rights: the peer's caret stands in the note's own text.
        const host = sideOf(await t.host())
        const peer = sideOf(await t.peer())
        const link = await shareWith(t, host, 'note', 'edit')
        await joinByToolbar(peer.page, link)
        await closeTitleBarList(peer)
        for (const side of [host, peer]) await liveOn(t, side)
        const settled = () => t.settled([host.page, peer.page], 20_000)
        await settled()
        t.step('the host puts a fence in the second item, the third right under it')
        await fenceInItem(t, host)
        await settled()
        t.step('the peer’s caret at the start of the item under the window')
        await clickOn(peer.page, peer.root.locator('.ezco-mde-body ol > li').last().locator('p').first().locator('strong'))
        await peer.page.keyboard.press('Home')
        await drawn(peer.page)
        await settled()
        await t.within(host.page, async () => (await tagsOf(host)).some((tag) => tag.kind === 'prose'), 10_000, 'the peer’s caret drawn on the host')
        const prose = (await tagsOf(host)).filter((tag) => tag.kind === 'prose')
        t.log('prose tags', JSON.stringify(prose))
        t.expect(prose.length === 1 && prose[0].middle.mine && prose[0].top.mine, `the tag over the window is drawn above it (${JSON.stringify(prose[0])})`)
        await t.shots('tag-under-window')
        t.step('the peer’s caret on the window’s first line')
        await clickOn(peer.page, peer.root.locator('.cm-editor[data-fence] .cm-line').first())
        await peer.page.keyboard.press('End')
        await drawn(peer.page)
        await settled()
        await t.within(host.page, async () => (await tagsOf(host)).some((tag) => tag.kind === 'code'), 10_000, 'the peer’s caret drawn in the host’s code')
        const code = (await tagsOf(host)).filter((tag) => tag.kind === 'code')
        t.log('code tags', JSON.stringify(code))
        t.expect(code.length === 1 && code[0].middle.mine && code[0].top.mine, `the tag on the first line is drawn whole (${JSON.stringify(code[0])})`)
        await t.shots('tag-first-line')
    },
}

// ------------------------------------------------------------------------------
// Critic cases
// ------------------------------------------------------------------------------

/**
 * A commenter forges `withdraw:` naming the OWNER's changes. `heardWithdrawal`
 * records any hash it does not hold (`withdrawnBy.set(hash, author)`, author
 * unchecked), and `integrate` drops one's OWN change when `withdrawnBy.has`
 * it, whoever withdrew it. So when the owner's session starts again (a
 * reload: the sidecar's changes integrated in its listing order) and a
 * forged withdrawal comes before the owner's own change, the owner's words
 * leave the owner's note. The forge is made with the session's own
 * `withdrawOwn` (its `pendingOwn` pointed at the owner's hashes), a dozen
 * times so one sorts before the owner's change.
 */
const forgedWithdrawal = {
    name: 'suggest-critic-forged-withdrawal-of-the-owner',
    tags: ['suggest', 'live'],
    timeout: 180_000,
    async run(t) {
        const pair = await vaultPair(t, { scope: 'note' })
        const words = ` owner ${fresh()}`
        t.step('the owner types in the first item')
        await typeInItem(pair.host, 0, words)
        await pair.settled()
        t.eq(await countIn(pair.host, words.trim()), 1, 'the owner’s words in the owner’s note')
        t.eq(await countIn(pair.peer, words.trim()), 1, 'and in the commenter’s')
        t.step('the commenter forges withdrawals of the owner’s changes')
        const named = await pair.peer.page.evaluate((n) => {
            const s = window.editor.storage.liveSession.session
            const me = s.options.signer.id
            const targets = [...s.changesByHash].filter(([, v]) => v.author !== me).map(([h]) => h)
            s.pendingOwn = () => new Set(targets)
            for (let i = 0; i < n; i++) s.withdrawOwn()
            return targets.length
        }, 12)
        t.log(`named ${named} of the owner's changes`)
        // The forge is refused on the owner's side (never applied, never
        // forwarded), so the two never hold the same changes again: wait
        // for the refusal, not for the pages to be in step.
        await t.within(pair.host.page, () => pair.host.page.evaluate(() => window.editor.storage.liveSession.session.rejected.some((r) => /withdrawal/.test(r.reason))), 20_000, 'the owner refuses the forged withdrawal')
        await idle(pair.host.page)
        t.step('the owner reloads')
        await pair.host.page.reload({ waitUntil: 'domcontentloaded' })
        // (Not `ready`'s idle: with the forge the owner's page stays
        // "loading" — itself part of the finding; logged.)
        await waitFor(pair.host.page, async () => (await textOf(pair.host.page)).includes('Edit together'), 30_000, 'the owner’s note drawn')
        await t.within(pair.host.page, () => pair.host.page.evaluate(() => window.editor?.storage.liveSession?.session?.ready === true), 30_000, 'the owner’s live document')
        const state = await pair.host.page.evaluate(() => window.editor.storage.testing.state())
        t.log(`owner after reload: busy ${JSON.stringify(state.busy)} live ${JSON.stringify(state.live)}`)
        t.eq(await countIn(pair.host, words.trim()), 1, 'the owner’s words still in the owner’s note after the reload')
        await pair.host.page.reload({ waitUntil: 'domcontentloaded' })
        await ready(pair.host.page, { withText: true, timeout: 30_000 })
        t.eq(await countIn(pair.host, words.trim()), 1, 'and in the owner’s file (the note read again)')
    },
}

/**
 * The suggester withdraws one stretch while the owner's acceptance of
 * another is on its way to her (her session takes no change meanwhile: the
 * network's delay, made deterministic by holding her `integrate`). Her
 * `withdrawOwn` takes out every pending change of hers, the accepted one
 * too, and types the kept stretch again as a fresh change; the acceptance
 * then brings the accepted change back. Each word must stand once on both
 * sides, nothing left proposed.
 */
const withdrawWhileAccepted = {
    name: 'suggest-critic-withdraw-while-accepted',
    tags: ['suggest', 'live'],
    timeout: 180_000,
    async run(t) {
        const pair = await vaultPair(t, { scope: 'note' })
        const [a, b] = ['alpha', 'bravo'].map((w) => ` ${w} ${fresh()}`)
        t.step('the peer suggests in the first and the last item')
        await typeInItem(pair.peer, 0, a)
        await typeInItem(pair.peer, 2, b)
        await pair.settled()
        await bothShow(t, pair, [a, b], 'two')
        t.step('the peer’s session holds what arrives; the host accepts the first')
        await pair.peer.page.evaluate(() => {
            const s = window.editor.storage.liveSession.session
            s.__integrate = s.integrate
            s.integrate = async () => {}
        })
        await clickOn(pair.host.page, pair.host.root.locator('.ezco-mde-body .ezco-mde-suggestion-controls .is-accept').first())
        await t.within(pair.host.page, async () => (await countIn(pair.host, a.trim())) === 1, 10_000, 'the first accepted on the host')
        t.step('the peer withdraws the second, then hears the acceptance')
        await clickOn(pair.peer.page, pair.peer.root.locator('.ezco-mde-body .ezco-mde-suggestion-withdraw .is-withdraw').last())
        await drawn(pair.peer.page)
        await pair.peer.page.evaluate(() => {
            const s = window.editor.storage.liveSession.session
            s.integrate = s.__integrate
            void s.enqueue(() => s.integrate())
        })
        await pair.settled()
        const peer = await drawnOf(pair.peer)
        const host = await drawnOf(pair.host)
        t.log(`after: peer ${JSON.stringify(peer)} host ${JSON.stringify(host)}`)
        t.eq(await countIn(pair.host, a.trim()), 1, 'the accepted words once in the host’s note')
        t.eq(await countIn(pair.peer, a.trim()), 1, 'and once in the peer’s')
        t.eq(host.ins, [], 'nothing left proposed on the host')
        t.eq(peer.pending, [], 'nothing pending on the peer')
        t.eq(await countIn(pair.peer, b.trim()), 0, 'the withdrawn words gone from the peer’s note')
    },
}

/**
 * The tag's `z-index: 4` against codeblock's `reassignZIndexes`
 * (extensions/codeblock.ts), which gives every `.cm-editor` on the page a
 * z-index of how many come at or after it: a window followed by six more
 * stands at 5 or more, over the tag again. The same caret as item 5's
 * case, four more fences at the note's end.
 */
const tagOverManyWindows = {
    name: 'suggest-critic-caret-tag-over-a-window-with-more-below',
    tags: ['suggest', 'live', 'presence'],
    timeout: 120_000,
    async run(t) {
        const host = sideOf(await t.host())
        const peer = sideOf(await t.peer())
        const link = await shareWith(t, host, 'note', 'edit')
        await joinByToolbar(peer.page, link)
        await closeTitleBarList(peer)
        for (const side of [host, peer]) await liveOn(t, side)
        const settled = () => t.settled([host.page, peer.page], 20_000)
        await settled()
        await fenceInItem(t, host)
        t.step('six more fences at the end of the note (set-up, by command)')
        await host.page.evaluate(() => {
            const editor = window.editor
            for (let i = 0; i < 6; i++) editor.commands.insertContentAt(editor.state.doc.content.size, { type: 'ezcodeBlock', attrs: { language: 'js' }, content: [{ type: 'text', text: `let more${i} = ${i}` }] })
        })
        await drawn(host.page)
        await settled()
        const z = await host.page.evaluate(() => [...window.editor.view.dom.querySelectorAll('.cm-editor[data-fence]')].map((el) => getComputedStyle(el).zIndex))
        t.log(`windows' z-index: ${JSON.stringify(z)}`)
        await clickOn(peer.page, peer.root.locator('.ezco-mde-body ol > li').last().locator('p').first().locator('strong'))
        await peer.page.keyboard.press('Home')
        await drawn(peer.page)
        await settled()
        await t.within(host.page, async () => (await tagsOf(host)).some((tag) => tag.kind === 'prose'), 10_000, 'the peer’s caret drawn on the host')
        const prose = (await tagsOf(host)).filter((tag) => tag.kind === 'prose')
        t.log('prose tags', JSON.stringify(prose))
        t.expect(prose.length === 1 && prose[0].middle.mine && prose[0].top.mine, `the tag over the window is drawn above it (${JSON.stringify(prose[0])})`)
    },
}

// ------------------------------------------------------------------------------
// The acceptance pass (2026-11-06): the items again, as the maintainer did
// them, and at most three neighbours each
// ------------------------------------------------------------------------------
//
// Written by the acceptance pass, without the stream's code read: the
// cases above are the builder's; these are the maintainer's own steps
// (docs/agent-2026-10-26/m5-acceptance.md, "## suggest (2026-11-06)").

/** A word of the note's own text in `side` selected by a double click (in
 *  the side's window: `?peer` has two notes in the page). */
async function selectIn(side, word) {
    await side.look()
    const body = await side.root.locator('.ezco-mde-body').first().elementHandle()
    const at = await side.page.evaluate(([el, w]) => {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const widget = node.parentElement.closest('[contenteditable="false"]')
            if (widget && widget !== el && el.contains(widget)) continue
            const i = node.textContent.indexOf(w)
            if (i < 0) continue
            const range = document.createRange()
            range.setStart(node, i)
            range.setEnd(node, i + w.length)
            node.parentElement.scrollIntoView({ block: 'center' })
            const r = range.getBoundingClientRect()
            return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
        }
        return null
    }, [body, word])
    if (!at) throw new Error(`no "${word}" in the side’s note`)
    await side.page.mouse.dblclick(at.x, at.y)
    await drawn(side.page)
    const selected = await side.page.evaluate(() => document.getSelection()?.toString() ?? '')
    if (!selected.includes(word)) throw new Error(`the double click selected ${JSON.stringify(selected)}, not "${word}"`)
}

/** A plain word (letters only, five or more) of item `n`'s own text, not
 *  in bold or a link: one a person deletes. */
async function plainWordOf(side, n) {
    await side.look()
    const handle = await itemText(side, n).elementHandle()
    return side.page.evaluate((p) => {
        const words = []
        for (const node of p.childNodes) if (node.nodeType === 3) words.push(...node.textContent.split(/\s+/))
        return words.find((w) => /^[a-z]{5,}$/i.test(w)) ?? null
    }, handle)
}

/** As `mirrored`, but a struck word has its own × and ✓ (the builder's
 *  helper counts one per pending addition): the sides agree on what is
 *  proposed, and the host has a ✓ for each of the peer's ×. */
async function agree(t, pair, why) {
    const peer = await drawnOf(pair.peer)
    const host = await drawnOf(pair.host)
    t.log(`${why}: peer ${JSON.stringify(peer)} host ${JSON.stringify(host)}`)
    t.eq(peer.ins, [], `${why}: nothing drawn beside the peer’s note as someone else’s`)
    t.eq(host.ins, peer.pending, `${why}: the host shows the peer’s pending additions as the peer does`)
    t.eq(host.del, peer.del, `${why}: and its deletions`)
    t.eq(host.accept, peer.withdraw, `${why}: a ✓ on the host for each × on the peer`)
    for (const each of peer.pending) {
        if (each.trim().length < 3) continue
        t.eq(await countIn(pair.peer, each.trim()), 1, `${why}: “${each.trim()}” once in the peer’s note`)
        t.eq(await countIn(pair.host, each.trim()), 0, `${why}: “${each.trim()}” not in the host’s note`)
    }
    return { peer, host }
}

/** The host's note text and Markdown, and its drawn suggestions, as one
 *  record to compare before and after. */
async function pictureOf(side) {
    const drawnNow = await drawnOf(side)
    await side.look()
    return { text: await textOf(side.page), drawn: drawnNow }
}

// Item 1, as reported: a whole-vault share, the owner with the note open,
// the peer adds words and takes a word out, opens another file, comes
// back, then takes back part of what she added by hand, leaves and comes
// back again. Asserted on both sides at each step: nothing doubled, her
// changes marked from the first key and the same after the return.
const acceptReturn = (inPage) => ({
    name: `accept-suggest-1-vault-return-${inPage ? 'peer-page' : 'two-browsers'}`,
    tags: ['suggest', 'live', 'accept', ...(inPage ? ['peer'] : [])],
    timeout: 240_000,
    async run(t) {
        const pair = await vaultPair(t, { inPage })
        const hostBefore = await noteText(pair.host)

        t.step('the first key: marked at once on the peer')
        await typeInItem(pair.peer, 0, ' ')
        await pair.peer.page.keyboard.type('Q')
        await drawn(pair.peer.page)
        await t.within(pair.peer.page, async () => (await drawnOf(pair.peer)).pending.join('').includes('Q'), 3000, 'the first key marked as the peer’s pending suggestion')
        const word = `kiwi${fresh()}`
        await typeKeys(pair.peer.page, word)

        t.step('the peer takes a word of item 3 out')
        const gone = await plainWordOf(pair.peer, 2)
        t.log(`the word taken out: ${gone}`)
        await selectIn(pair.peer, gone)
        await pair.peer.page.keyboard.press('Backspace')
        await drawn(pair.peer.page)
        await pair.settled()
        const typed = await agree(t, pair, 'typed')
        t.expect(typed.peer.pending.join('').includes(`Q${word}`), 'typed: the words added, pending on the peer')
        t.expect(typed.peer.del.join('').includes(gone), 'typed: the word taken out struck on the peer, where it stood')
        t.expect(typed.host.del.join('').includes(gone), 'typed: and struck on the host')
        t.eq(await noteText(pair.host).then((x) => x === hostBefore), true, 'typed: the host’s note itself unchanged (the words are suggestions)')
        const peerTyped = await pictureOf(pair.peer)
        const hostTyped = await pictureOf(pair.host)
        await pair.shots('typed')

        t.step('the peer opens test.md and comes back')
        await openIn(pair.peer, 'test.md')
        await pair.settled()
        await openIn(pair.peer, 'sharing.md')
        await liveOn(t, pair.peer)
        await pair.settled()
        const peerBack = await pictureOf(pair.peer)
        const hostBack = await pictureOf(pair.host)
        t.eq(peerBack, peerTyped, 'back: the peer’s note and its marks as before leaving')
        t.eq(hostBack, hostTyped, 'back: the host’s note and its marks as before')
        await agree(t, pair, 'back')
        await pair.shots('back')

        t.step('the peer takes back her added word by hand (selected, Backspace)')
        await selectIn(pair.peer, `Q${word}`)
        await pair.peer.page.keyboard.press('Backspace')
        await drawn(pair.peer.page)
        await pair.settled()
        const byHand = await agree(t, pair, 'by hand')
        t.expect(!byHand.peer.pending.join('').includes(word), 'by hand: the added word gone from the peer’s marks')
        t.expect(!byHand.host.ins.join('').includes(word), 'by hand: and from the host’s')
        t.eq(await countIn(pair.peer, word), 0, 'by hand: not in the peer’s note')
        t.expect(byHand.host.del.join('').includes(gone), 'by hand: the struck word still proposed on the host')
        t.eq(await noteText(pair.host), hostBefore, 'by hand: the host’s note itself unchanged')
        await pair.shots('by-hand')

        t.step('leave and return once more: the same')
        const peerHand = await pictureOf(pair.peer)
        const hostHand = await pictureOf(pair.host)
        await openIn(pair.peer, 'test.md')
        await pair.settled()
        await openIn(pair.peer, 'sharing.md')
        await liveOn(t, pair.peer)
        await pair.settled()
        t.eq(await pictureOf(pair.peer), peerHand, 'again: the peer as before leaving')
        t.eq(await pictureOf(pair.host), hostHand, 'again: the host as before')
        await pair.shots('again')

        t.step('the host presses ✓ on the addition it is offered in item 1')
        const accept = itemText(pair.host, 0).locator('.ezco-mde-suggestion-controls .is-accept')
        t.log(`✓ in item 1 on the host: ${await accept.count()}, titled ${await accept.first().getAttribute('title').catch(() => null)}`)
        if ((await accept.count()) > 0) {
            await clickOn(pair.host.page, accept.first())
            await pair.settled()
            t.eq(await countIn(pair.host, word), 0, 'accepted: the word she took back not in the host’s note')
            t.eq(await countIn(pair.peer, word), 0, 'accepted: nor in the peer’s')
            await pair.shots('accepted')
        }
    },
})

// Neighbour of item 1: the same taking back by hand, without leaving the
// note first; then the host presses ✓ on what it is shown.
const acceptByHandStay = {
    name: 'accept-suggest-1n-by-hand-without-leaving',
    tags: ['suggest', 'live', 'accept'],
    timeout: 240_000,
    async run(t) {
        const pair = await vaultPair(t)
        const word = `fig${fresh()}`
        t.step('the peer adds two words, waits for the host to show them')
        await typeInItem(pair.peer, 0, ` ${word} kept`)
        await pair.settled()
        await agree(t, pair, 'typed')
        t.step('the peer selects her first word and deletes it')
        await selectIn(pair.peer, word)
        await pair.peer.page.keyboard.press('Backspace')
        await drawn(pair.peer.page)
        await pair.settled()
        const after = await agree(t, pair, 'by hand')
        t.expect(!after.host.ins.join('').includes(word), 'by hand: the host no longer offers the deleted word')
        await pair.shots('by-hand')
        t.step('the host presses ✓ on what it is offered')
        await clickOn(pair.host.page, pair.host.root.locator('.ezco-mde-body .ezco-mde-suggestion-controls .is-accept').first())
        await pair.settled()
        t.eq(await countIn(pair.host, word), 0, 'accepted: the word she took back not in the host’s note')
        t.eq(await countIn(pair.peer, word), 0, 'accepted: nor in hers')
        t.eq(await countIn(pair.host, 'kept'), await countIn(pair.peer, 'kept'), 'accepted: both notes agree')
        await pair.shots('accepted')
    },
}

// Neighbour of item 1: the OWNER leaves the note and comes back while the
// peer's suggestions are pending (the other side of the report's step).
const acceptOwnerReturns = {
    name: 'accept-suggest-1n-owner-leaves-and-returns',
    tags: ['suggest', 'live', 'accept'],
    timeout: 240_000,
    async run(t) {
        const pair = await vaultPair(t)
        const words = ` plum ${fresh()}`
        t.step('the peer suggests; the owner opens test.md and comes back')
        await typeInItem(pair.peer, 1, words)
        await pair.settled()
        await bothShow(t, pair, [words], 'typed')
        await openIn(pair.host, 'test.md')
        await pair.settled()
        t.step('the peer types more while the owner is away')
        const more = ` pear ${fresh()}`
        await typeInItem(pair.peer, 0, more)
        await pair.settled()
        await openIn(pair.host, 'sharing.md')
        await liveOn(t, pair.host)
        await pair.settled()
        await bothShow(t, pair, [more, words], 'owner back')
        await pair.shots('owner-back')
    },
}

// Item 1's withdrawal, in the maintainer's setup (the whole vault), after a
// return: one stretch by its ×, a struck word by its ×, several by the
// selection, all by the palette. Neighbour inside it: a withdrawn deletion
// puts the word back on both sides.
const acceptWithdraw = {
    name: 'accept-suggest-1-withdraw-in-the-vault',
    tags: ['suggest', 'live', 'accept'],
    timeout: 240_000,
    async run(t) {
        const pair = await vaultPair(t)
        const original = await noteText(pair.peer)
        const hostOriginal = await noteText(pair.host)
        const [a, b, c] = ['lima', 'mango', 'nectar'].map((w) => ` ${w}${fresh()}`)
        t.step('three additions, a word struck, then away and back')
        await typeInItem(pair.peer, 0, a)
        await typeInItem(pair.peer, 1, b)
        await typeInItem(pair.peer, 2, c)
        const gone = await plainWordOf(pair.peer, 1)
        await selectIn(pair.peer, gone)
        await pair.peer.page.keyboard.press('Backspace')
        await drawn(pair.peer.page)
        await pair.settled()
        await openIn(pair.peer, 'test.md')
        await pair.settled()
        await openIn(pair.peer, 'sharing.md')
        await liveOn(t, pair.peer)
        await pair.settled()
        const start = await agree(t, pair, 'back')
        t.log(`pending ${JSON.stringify(start.peer.pending)} struck ${JSON.stringify(start.peer.del)}`)
        await pair.shots('four')

        t.step('one: the × after the first addition')
        const firstX = pair.peer.root.locator('.ezco-mde-body .ezco-mde-suggestion-withdraw .is-withdraw').first()
        t.log('first × title', await firstX.getAttribute('title'))
        await clickOn(pair.peer.page, firstX)
        await pair.settled()
        const one = await agree(t, pair, 'one')
        t.expect(!one.peer.pending.join('').includes(a.trim()), 'one: the first gone on the peer')
        t.expect(!one.host.ins.join('').includes(a.trim()), 'one: and on the host')
        t.expect(one.host.ins.join('').includes(b.trim()) && one.host.ins.join('').includes(c.trim()), 'one: the others still proposed')
        await pair.shots('one')

        t.step('the struck word: its ×, the word back on both')
        const struck = (await drawnOf(pair.peer)).del.join('').includes(gone)
        t.expect(struck, 'the struck word drawn on the peer')
        // The × of the stretch that holds the struck word: the item's own.
        const itemX = itemText(pair.peer, 1).locator('.ezco-mde-suggestion-withdraw .is-withdraw')
        t.log(`× in item 2: ${await itemX.count()}`)
        if ((await itemX.count()) > 0) {
            await clickOn(pair.peer.page, itemX.first())
            await pair.settled()
            const two = await agree(t, pair, 'struck withdrawn')
            t.expect(!two.peer.del.join('').includes(gone), 'struck withdrawn: not struck on the peer')
            t.expect(!two.host.del.join('').includes(gone), 'struck withdrawn: not struck on the host')
            t.eq(await countIn(pair.peer, gone) > 0, true, 'struck withdrawn: the word in the peer’s note')
            await pair.shots('struck-withdrawn')
        } else t.expect(false, 'a × in item 2 for the struck word')

        t.step('all: Withdraw all my suggestions')
        await command(pair.peer, 'Withdraw all my suggestions')
        await pair.settled()
        const none = await agree(t, pair, 'all')
        t.eq([none.peer.pending.length, none.peer.del.length, none.host.ins.length, none.host.del.length], [0, 0, 0, 0], 'all: nothing proposed on either side')
        t.eq(await noteText(pair.peer), original, 'all: the peer’s note as it was')
        t.eq(await noteText(pair.host), hostOriginal, 'all: the host’s note as it was')
        await pair.shots('all')

        t.step('and they stay withdrawn after a return')
        await openIn(pair.peer, 'test.md')
        await pair.settled()
        await openIn(pair.peer, 'sharing.md')
        await liveOn(t, pair.peer)
        await pair.settled()
        t.eq(await noteText(pair.peer), original, 'after a return: the peer’s note as it was')
        const after = await agree(t, pair, 'after a return')
        t.eq([after.peer.pending.length, after.host.ins.length], [0, 0], 'after a return: nothing proposed')
    },
}

// Item 2, as reported: live, a whole-vault share for comments and
// suggestions, the peer connected; the AUTHOR opens a fence with ``` and
// names a file, then one with ~~~ and another file. Both fences hold their
// files on both sides. Neighbour: Stop editing live and Edit live again
// (the report: off, the files fill). Neighbour: the peer leaves and comes back: the fences still
// full.
async function fenceFieldThen(t, side, opener, file, { named = false } = {}) {
    await paragraphUnderList(side)
    if (named) {
        await typeKeys(side.page, `${opener}${file} `)
    } else {
        await typeKeys(side.page, opener)
        await t.within(side.page, () => side.page.evaluate(() => !!document.activeElement?.classList.contains('cm-toolbar-input') && !!document.activeElement.closest('.cm-editor[data-fence]')), 5000, `the ${opener} fence’s field to take the focus`)
        await typeKeys(side.page, file)
        await focusedFieldAnswered(side.page)
        await side.page.keyboard.press('Enter')
    }
    await drawn(side.page)
}

const acceptEmbed = (inPage) => ({
    name: `accept-suggest-2-embed-backticks-tildes-${inPage ? 'peer-page' : 'two-browsers'}`,
    tags: ['suggest', 'live', 'files', 'accept', ...(inPage ? ['peer'] : [])],
    timeout: 240_000,
    async run(t) {
        const pair = await vaultPair(t, { inPage })
        // The demo vault's code files (example.ts is item 2's builder case's).
        const candidates = ['example.ts', 'example.rs', 'example.py', 'example.js', 'example.json', 'main.rs', 'README.md', 'test.md']
        const have = []
        for (const f of candidates) if (await vaultFile(pair.host, f)) have.push(f)
        t.log(`vault files found: ${JSON.stringify(have)}`)
        const [first, second] = [have[0], have.find((f) => f !== have[0] && !f.endsWith('.md')) ?? have[1]]
        const checks = []
        for (const [opener, file, named] of [['```', first, false], ['~~~', second, false]]) {
            t.step(`the host opens a fence with ${opener}${named ? ' and its name' : ''} and names ${file}`)
            await fenceFieldThen(t, pair.host, opener, file, { named })
            await pair.settled()
            checks.push([opener, file, named, await vaultFile(pair.host, file)])
            for (const side of [pair.host, pair.peer]) {
                const who = side === pair.host ? 'host' : 'peer'
                const fence = await fenceOf(side, file)
                const want = checks.at(-1)[3]?.trim()
                t.eq(fence.text?.trim()?.slice(0, 80), want?.slice(0, 80), `${opener}${named ? ' named' : ''} ${file}: the ${who}’s fence holds the file`)
                t.eq(fence.drawn?.trim()?.slice(0, 80), want?.slice(0, 80), `${opener}${named ? ' named' : ''} ${file}: the ${who}’s window draws it`)
            }
            await pair.shots(`fence-${file.replace(/\W/g, '-')}`)
        }
        t.step('the peer leaves and comes back: every fence still full')
        await openIn(pair.peer, 'test.md')
        await pair.settled()
        await openIn(pair.peer, 'sharing.md')
        await liveOn(t, pair.peer)
        await pair.settled()
        for (const [opener, file, named, content] of checks) {
            for (const side of [pair.host, pair.peer]) {
                const fence = await fenceOf(side, file)
                t.eq(fence.drawn?.trim()?.slice(0, 80), content?.trim()?.slice(0, 80), `after a return: ${opener}${named ? ' named' : ''} ${file} drawn on the ${side === pair.host ? 'host' : 'peer'}`)
            }
        }
        await pair.shots('after-return')
        t.step('the host stops editing live and starts again: the fences still full')
        await command(pair.host, 'Stop editing live')
        await idle(pair.host.page)
        await command(pair.host, 'Edit live')
        await liveOn(t, pair.host)
        await pair.settled()
        for (const [opener, file, , content] of checks) {
            for (const side of [pair.host, pair.peer]) {
                const fence = await fenceOf(side, file)
                t.eq(fence.drawn?.trim()?.slice(0, 80), content?.trim()?.slice(0, 80), `live again: ${opener} ${file} drawn on the ${side === pair.host ? 'host' : 'peer'}`)
            }
        }
        await pair.shots('live-again')
    },
})

// Item 3, as asked: two runs apart (an added word in item 1, a word
// replaced in item 3) have a control each, at the edge of the run; a ✓
// outlines what it takes and takes only its run; × drops only its own.
// Neighbour: the replacement (struck and added together) is one run, one
// control. Neighbour: the controls' titles say what is committed.
const acceptControls = {
    name: 'accept-suggest-3-two-runs-two-controls',
    // (Open until the post-acceptance round: the runs stay one chain, the
    // later made on the earlier, and the controls now say and show it.)
    tags: ['suggest', 'live', 'accept'],
    timeout: 240_000,
    async run(t) {
        const pair = await vaultPair(t)
        const word = ` quince${fresh()}`
        const instead = `rowan${fresh()}`
        t.step('the peer adds a word to item 1 and replaces a word in item 3')
        await typeInItem(pair.peer, 0, word)
        const gone = await plainWordOf(pair.peer, 2)
        await selectIn(pair.peer, gone)
        await typeKeys(pair.peer.page, instead)
        await drawn(pair.peer.page)
        await pair.settled()
        await agree(t, pair, 'two runs')
        const where = await pair.host.page.evaluate(() => {
            const body = window.editor.view.dom
            const box = (el) => {
                const r = el.getBoundingClientRect()
                return { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right) }
            }
            return [...body.querySelectorAll('ol > li')].map((li, i) => ({
                item: i,
                pieces: [...li.querySelectorAll('.ezco-mde-suggestion-ins, .ezco-mde-suggestion-del')].map((el) => ({ text: el.textContent, ...box(el) })),
                controls: [...li.querySelectorAll('.ezco-mde-suggestion-controls')].map((c) => ({ ...box(c), titles: [...c.querySelectorAll('button')].map((b) => b.getAttribute('title')) })),
            })).filter((x) => x.pieces.length || x.controls.length)
        })
        t.log('host runs', JSON.stringify(where))
        t.eq(where.map((x) => x.controls.length), [1, 1], 'a control for each run, in its own item')
        for (const x of where) {
            const last = x.pieces.at(-1)
            const c = x.controls[0]
            if (!last || !c) continue
            // At the run's edge: on its last piece's line, at its end (the
            // control is drawn inside the last piece's box, so the box's
            // right edge is the control's).
            t.expect(Math.abs(c.right - last.right) < 40 && c.top < last.bottom && c.bottom > last.top, `item ${x.item + 1}: the control at the run’s last piece’s end (${JSON.stringify({ last, c })})`)
        }
        // Neighbour: two runs apart are one chain (the later made on the
        // earlier: an Automerge change depends on everything before it,
        // her earlier suggestion included). Decided in the post-acceptance
        // round: kept, and every control says and shows what it commits.
        // The first's × names the second (it drops it), the second's ✓
        // names the first (it takes it); the first's ✓ and the second's ×
        // commit only their own.
        const [first, second] = where.map((x) => x.controls[0]?.titles ?? [])
        t.expect(first.some((title) => title.startsWith('Reject') && title.includes(instead)), `item 1: its × says it drops the later run (${JSON.stringify(first)})`)
        t.expect(first.some((title) => title.startsWith('Accept') && !title.includes(instead)), 'item 1: its ✓ takes only its own run')
        t.expect(second.some((title) => title.startsWith('Accept') && title.includes(word.trim())), `item 3: its ✓ says it takes the earlier run (${JSON.stringify(second)})`)
        await pair.shots('two-runs')

        t.step('pointing at the first control outlines every run its buttons commit; its × the same')
        const firstControl = itemText(pair.host, 0).locator('.ezco-mde-suggestion-controls')
        // The pill's own edge, by the mouse (its buttons fill it).
        const pill = await firstControl.boundingBox()
        await pair.host.page.mouse.move(pill.x + 1, pill.y + pill.height / 2)
        await drawn(pair.host.page)
        const all = await outlinedOf(pair.host)
        t.expect(all.some((x) => x.includes(word.trim())) && all.some((x) => x.includes(instead)), `the control outlines both runs (${JSON.stringify(all)})`)
        await itemText(pair.host, 0).locator('.ezco-mde-suggestion-controls .is-reject').hover()
        await drawn(pair.host.page)
        const dropped = await outlinedOf(pair.host)
        t.expect(dropped.some((x) => x.includes(word.trim())) && dropped.some((x) => x.includes(instead)), `its × outlines both runs (${JSON.stringify(dropped)})`)

        t.step('pointing at the first ✓ outlines only the first run')
        const firstAccept = itemText(pair.host, 0).locator('.ezco-mde-suggestion-controls .is-accept')
        await firstAccept.hover()
        await drawn(pair.host.page)
        const outlined = await outlinedOf(pair.host)
        t.log('outlined', JSON.stringify(outlined))
        t.expect(outlined.some((x) => x.includes(word.trim())), 'the first run outlined')
        t.expect(!outlined.some((x) => x.includes(instead) || x.includes(gone)), 'the other run not outlined')
        await pair.shots('pointed')

        t.step('✓ of the first; × of the second')
        await clickOn(pair.host.page, firstAccept)
        await pair.settled()
        await clickOn(pair.host.page, itemText(pair.host, 2).locator('.ezco-mde-suggestion-controls button[title^="Reject"]').first())
        await pair.settled()
        for (const side of [pair.host, pair.peer]) {
            const who = side === pair.host ? 'host' : 'peer'
            const text = await noteText(side)
            t.expect(text.includes(word.trim()), `${who}: the accepted word in the note`)
            t.expect(!text.includes(instead), `${who}: the rejected replacement not in the note`)
            t.expect(text.includes(gone), `${who}: the word it would replace kept`)
            const d = await drawnOf(side)
            t.eq([d.ins.length, d.del.length, d.pending.length], [0, 0, 0], `${who}: nothing proposed left`)
        }
        await pair.shots('committed')
    },
}

// Item 4, as asked: suggested additions in a colour apart from comments,
// light and dark; deletions apart from both. A comment by the host and an
// addition by the peer in the same note, compared as drawn, then ☾.
const acceptColours = {
    name: 'accept-suggest-4-colours-light-dark',
    tags: ['suggest', 'live', 'comments', 'accept'],
    timeout: 240_000,
    async run(t) {
        const pair = await vaultPair(t, { scope: 'note' })
        t.step('the host comments on a word of item 1')
        const commented = await plainWordOf(pair.host, 0)
        await selectIn(pair.host, commented)
        await commentWithKey(pair.host.page, `about ${fresh()}`)
        t.step('the peer adds words and strikes one')
        await typeInItem(pair.peer, 1, ` sorrel${fresh()}`)
        const gone = await plainWordOf(pair.peer, 2)
        await selectIn(pair.peer, gone)
        await pair.peer.page.keyboard.press('Backspace')
        await drawn(pair.peer.page)
        await pair.settled()
        const colours = (side) => side.page.evaluate(() => {
            const body = window.editor.view.dom
            const look = (sel) => {
                const el = body.querySelector(sel)
                if (!el) return null
                const s = getComputedStyle(el)
                return { bg: s.backgroundColor, line: s.textDecorationLine.includes('line-through') ? 'strike' : s.borderBottomStyle !== 'none' ? `border ${s.borderBottomColor}` : `${s.textDecorationLine} ${s.textDecorationColor}`, color: s.color }
            }
            return { comment: look('.ezco-mde-comment'), ins: look('.ezco-mde-suggestion-ins'), pending: look('.ezco-mde-suggestion-pending'), del: look('.ezco-mde-suggestion-del') }
        })
        for (const theme of ['light', 'dark']) {
            if (theme === 'dark') {
                for (const side of [pair.host, pair.peer]) await side.page.locator('.theme-toggle button[aria-label="Dark"]').click()
                for (const side of [pair.host, pair.peer]) await drawn(side.page)
            }
            const host = await colours(pair.host)
            const peer = await colours(pair.peer)
            t.log(`${theme}: host ${JSON.stringify(host)} peer ${JSON.stringify(peer)}`)
            t.expect(!!host.comment && !!host.ins && !!host.del, `${theme}: the host draws a comment, an addition and a deletion`)
            if (host.comment && host.ins) t.expect(host.ins.bg !== host.comment.bg && host.ins.line !== host.comment.line, `${theme}: the host’s addition coloured apart from the comment`)
            if (host.del && host.ins) t.expect(host.ins.bg !== host.del.bg || host.ins.line !== host.del.line, `${theme}: and apart from the deletion`)
            // The peer's own addition in the same hue as the host sees it
            // (its alpha may differ: one's own drawn lighter).
            const hue = (c) => c?.replace(/\s*\/\s*[\d.]+\)$/, ')')
            if (peer.pending && host.ins) t.eq(hue(peer.pending.bg), hue(host.ins.bg), `${theme}: the peer’s own addition in the host’s hue`)
            if (peer.comment && peer.pending) t.expect(peer.pending.bg !== peer.comment.bg, `${theme}: on the peer too, apart from the comment`)
            await pair.shots(theme)
        }
    },
}

// Item 5, as reported (the maintainer's share: suggest rights, the whole
// vault): the commenter's caret in prose right under a code window, its tag
// over the window drawn whole on the host, in two browsers and in `?peer`.
// Neighbour: the host's caret, seen by the peer, under the same window (the
// tag over a window on the commenter's side).
const acceptTag = (inPage) => ({
    name: `accept-suggest-5-tag-over-window-${inPage ? 'peer-page' : 'two-browsers'}`,
    tags: ['suggest', 'live', 'presence', 'accept', ...(inPage ? ['peer'] : [])],
    timeout: 240_000,
    async run(t) {
        const pair = await vaultPair(t, { inPage })
        t.step('the host puts a fence in item 2, item 3 right under it')
        await fenceInItem(t, pair.host)
        await pair.settled()
        for (const [mover, watcher] of [[pair.peer, pair.host], [pair.host, pair.peer]]) {
            const who = mover === pair.peer ? 'peer' : 'host'
            t.step(`the ${who}’s caret at the start of the item under the window`)
            await mover.look()
            await clickOn(mover.page, mover.root.locator('.ezco-mde-body ol > li').last().locator('p').first().locator('strong'))
            await mover.page.keyboard.press('Home')
            await drawn(mover.page)
            await pair.settled()
            await t.within(watcher.page, async () => (await tagsOf(watcher)).some((tag) => tag.kind === 'prose'), 10_000, `the ${who}’s caret drawn on the other side`)
            const tags = (await tagsOf(watcher)).filter((tag) => tag.kind === 'prose')
            t.log(`${who}'s tag seen`, JSON.stringify(tags))
            t.expect(tags.length >= 1 && tags.every((tag) => tag.middle.mine && tag.top.mine), `the ${who}’s tag drawn whole over the window (${JSON.stringify(tags)})`)
            await pair.shots(`${who}-tag`)
        }
    },
})

export const scenarios = [leaveAndReturn(false), leaveAndReturn(true), withdraw, ownCode, embedLive(false), embedLive(true), runEnd, tagsOverCode, forgedWithdrawal, withdrawWhileAccepted, tagOverManyWindows, acceptReturn(false), acceptReturn(true), acceptOwnerReturns, acceptByHandStay, acceptWithdraw, acceptEmbed(false), acceptEmbed(true), acceptControls, acceptColours, acceptTag(false), acceptTag(true)]
