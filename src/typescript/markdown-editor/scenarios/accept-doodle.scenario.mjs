// SPDX-License-Identifier: AGPL-3.0-only
// ==============================================================================
// Mission 4, stream doodle (B8): a collaborative drawing in the note, one
// matrix
// ==============================================================================
//
// The maintainer: "A `/doodle` or `/draw` component (a simple collaborative
// drawing canvas, where content is synchronized to a file … on the
// filesystem/vault)." A doodle is a ```` ```doodle <file>.svg ```` fence
// drawn as a sheet (extensions/doodle.ts); docs/agent-2026-10-26/m4-doodle.md
// has the format and the record.
//
// Strokes are drawn with `page.mouse` on the sheet (press, a move in
// steps, release), as a person draws. Every wait is on exposed state
// (`state().doodles`: each doodle's strokes as drawn, a refusal said;
// lib.mjs's `idle`, `settled`), never a sleep.

import { fileOpen, idle, joinByToolbar, markdownOf, menuShown, openFile, ready, sharedPair, shareNote, slash, stateOf, statusOf, typeAt, typeKeys, waitFor } from './lib.mjs'

// ------------------------------------------------------------------------------
// Helpers
// ------------------------------------------------------------------------------

const fresh = () => Math.random().toString(36).slice(2, 7)

/** The note's doodles as drawn (the test surface). */
const doodlesOf = async (page) => (await stateOf(page))?.doodles ?? []

/** Until the first doodle shows `n` strokes. */
const strokesShown = (t, page, n, what) =>
    t.within(page, async () => (await doodlesOf(page))[0]?.strokes.length === n, 10_000, what ?? `${n} strokes drawn`)

/** A file of the page's vault (the host's: the editor's files), as text. */
const fileOf = (page, path) => page.evaluate((p) => window.editor.storage.persistence.options.fs.readFile(p).then(String).catch(() => null), path)

/** The `<path>`s of an SVG's text, as `author/t` keys. */
const pathKeys = (svg) => [...String(svg ?? '').matchAll(/<path\b[^>]*data-author="([^"]*)"[^>]*data-t="([^"]*)"/g)].map((m) => `${m[1]}/${m[2]}`)

/** A new note of its own (the title bar's "Create new file"), focused, a
 *  line typed and a new line under it: where `/doodle` goes. */
async function newNote(t, page, name, line) {
    const field = page.locator('.mac-titlebar .cm-toolbar-input').first()
    await field.click()
    await page.keyboard.press('Control+KeyA')
    await typeKeys(page, name)
    await waitFor(page, () => page.evaluate(() => [...document.querySelectorAll('.cm-search-result-label')].some((r) => r.textContent.startsWith('Create new file'))), 5000, 'Create new file')
    await page.locator('.cm-search-result-label', { hasText: 'Create new file' }).first().click()
    await waitFor(page, () => page.evaluate(() => document.activeElement?.classList.contains('ezco-mde-body')), 10_000, 'the new note focused')
    await typeKeys(page, line)
    await page.keyboard.press('Enter')
    await idle(page)
}

/** A doodle made where the caret is by the slash command `command`
 *  (`doodle`, or its alias `draw`), until it is drawn and its file read. */
async function makeDoodle(t, page, command = 'doodle') {
    await slash(page, command, { label: 'Doodle' })
    await t.within(page, async () => (await doodlesOf(page)).length === 1, 10_000, 'the doodle drawn')
    await idle(page)
    return (await doodlesOf(page))[0]?.file
}

/** A stroke on the `index`th doodle's sheet, from `from` to `to` (each a
 *  fraction of the sheet's width and height), the pointer moved in
 *  `steps`; `hold` keeps the button down (released later by the caller). */
async function stroke(page, from, to, { index = 0, steps = 12, hold = false } = {}) {
    const sheet = page.locator('.ezco-mde-doodle-sheet').nth(index)
    await sheet.scrollIntoViewIfNeeded()
    const box = await sheet.boundingBox()
    const at = ([fx, fy]) => [box.x + fx * box.width, box.y + fy * box.height]
    await page.mouse.move(...at(from))
    await page.mouse.down()
    await page.mouse.move(...at(to), { steps })
    if (!hold) await page.mouse.up()
}

/** Joined and live, the live document in. */
async function liveOn(t, page) {
    await t.within(page, async () => /\blive\b/.test((await statusOf(page)) ?? ''), 20_000, 'the status to say live')
    await t.within(page, () => page.evaluate(() => window.editor?.storage.liveSession?.session?.ready === true), 20_000, 'the live document')
}

/** The host's note `name` (open already, or opened from the vault). */
async function onNote(page, name) {
    if ((await stateOf(page))?.file?.path === name) return
    await openFile(page, name)
    await fileOpen(page, name)
    await idle(page)
}

export const scenarios = []

// ------------------------------------------------------------------------------
// Item 2: the block. /doodle, drawn with the pointer in two inks, Undo of
// one's own last stroke, the file written through the vault, the Markdown
// as written, and the drawing read back after a reload.
// ------------------------------------------------------------------------------

scenarios.push({
    name: 'accept-doodle-2-draw-undo-reload',
    tags: ['accept', 'doodle', 'accept-doodle', 'item-2'],
    async run(t) {
        const host = await t.host()
        const id = fresh()
        const name = `doodle-${id}.md`
        t.step('a note of its own, /doodle under its first line')
        await newNote(t, host, name, `# Sketch ${id}`)
        const file = await makeDoodle(t, host)
        t.log(`file ${file}`)
        t.expect(/^attachments\/doodle-[a-z0-9]{1,6}\.svg$/.test(file ?? ''), `the doodle names a new SVG under attachments/ (${file})`)
        t.expect((await markdownOf(host)).includes('```doodle ' + file + '\n<svg'), 'the note holds the fence, the kind and the file, the sheet as its body')
        await t.shots('made')

        t.step('two strokes: one in ink, one in red')
        await stroke(host, [0.1, 0.2], [0.4, 0.6])
        await strokesShown(t, host, 1, 'the first stroke drawn')
        await host.locator('.ezco-mde-doodle-ink[data-ink="red"]').click()
        await stroke(host, [0.5, 0.7], [0.9, 0.3])
        await strokesShown(t, host, 2, 'the second stroke drawn')
        const inks = await host.evaluate(() => [...document.querySelectorAll('.ezco-mde-doodle-sheet g > path')].map((p) => p.dataset.ink))
        t.eq(inks, ['ink', 'red'], 'drawn in the inks chosen')
        const colour = await host.evaluate(() => getComputedStyle(document.querySelectorAll('.ezco-mde-doodle-sheet g > path')[1]).stroke)
        const danger = await host.evaluate(() => {
            const probe = document.createElement('span')
            probe.style.color = 'var(--ezco-mde-danger)'
            document.querySelector('.ezco-mde-body').append(probe)
            const c = getComputedStyle(probe).color
            probe.remove()
            return c
        })
        t.eq(colour, danger, 'red is the chrome’s danger colour')
        await idle(host)
        await t.shots('two strokes')

        t.step('Undo on the sheet (Ctrl+Z) takes the last stroke away')
        const before = (await doodlesOf(host))[0].strokes
        await host.keyboard.press('Control+KeyZ')
        await strokesShown(t, host, 1, 'one stroke left after Undo')
        t.eq((await doodlesOf(host))[0].strokes, before.slice(0, 1), 'the first stroke is the one left')
        await idle(host)

        t.step('the file in the vault: the one stroke, the Markdown as written')
        await t.within(host, async () => pathKeys(await fileOf(host, file)).length === 1, 10_000, 'the file holds one stroke')
        const svg = await fileOf(host, file)
        t.eq(pathKeys(svg), before.slice(0, 1), 'the file’s stroke is the one drawn')
        t.expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"') && svg.trimEnd().endsWith('</svg>'), 'the file is an SVG document')
        const note = await fileOf(host, name)
        t.expect(note?.includes('```doodle ' + file + '\n' + svg + '```'), 'the note’s fence: the kind, the file, its text as the body')
        await t.shots('undone')

        t.step('a reload: the drawing read back')
        await host.reload({ waitUntil: 'domcontentloaded' })
        await ready(host, { withText: true })
        await onNote(host, name)
        await strokesShown(t, host, 1, 'the stroke drawn again after the reload')
        t.eq((await doodlesOf(host))[0]?.strokes, before.slice(0, 1), 'the same stroke')
        await t.shots('reloaded')
    },
})

// ------------------------------------------------------------------------------
// Item 3: two peers drawing at once. The host makes a doodle (by `/draw`,
// the alias) with a stroke, shares the note to edit; the peer joins; both
// draw at the same moment (each button down, both moves, both released
// together); both end with both strokes, the host's file holds both, a
// reload of either shows both. Undo takes only one's own.
// ------------------------------------------------------------------------------

scenarios.push({
    name: 'accept-doodle-3-two-peers-at-once',
    tags: ['accept', 'doodle', 'accept-doodle', 'item-3', 'live'],
    async run(t) {
        const host = await t.host()
        const id = fresh()
        const name = `doodle-pair-${id}.md`
        t.step('the host: a note, a doodle by /draw, a stroke')
        await newNote(t, host, name, `# Together ${id}`)
        const file = await makeDoodle(t, host, 'draw')
        await stroke(host, [0.05, 0.1], [0.3, 0.1])
        await strokesShown(t, host, 1, 'the host’s first stroke')
        await idle(host)

        t.step('shared to edit, the peer joins')
        const link = await shareNote(host, 'edit')
        await host.keyboard.press('Escape')
        const peer = await t.peer()
        await joinByToolbar(peer, link)
        await liveOn(t, host)
        await liveOn(t, peer)
        await strokesShown(t, peer, 1, 'the peer sees the host’s stroke')
        await t.settled([host, peer])
        await t.shots('joined')

        t.step('both draw at once')
        await host.locator('.ezco-mde-doodle-ink[data-ink="blue"]').click()
        await peer.locator('.ezco-mde-doodle-ink[data-ink="amber"]').click()
        if (t.browser === 'firefox') {
            // Playwright's Firefox has one pointer for the pages of a
            // browser (its contexts share the content process's mouse and
            // its capture): with the host's button held, the peer's moves
            // went to the host's sheet (the host's stroke zigzagged between
            // the two lines, the peer drew none). So here the strokes are
            // made one after the other with no wait between them; whether
            // the second is made before the first arrives is the clock's,
            // so the merge of concurrent strokes is proven in Chromium
            // (below, both held at once, and two heads after). The
            // harness's limit, not the editor's.
            await stroke(host, [0.2, 0.5], [0.45, 0.9])
            await stroke(peer, [0.6, 0.2], [0.85, 0.8])
        } else {
            // Both buttons down and both moves made before either is let
            // go: two strokes in flight together, released together.
            await stroke(host, [0.2, 0.5], [0.45, 0.9], { hold: true })
            await stroke(peer, [0.6, 0.2], [0.85, 0.8], { hold: true })
            await t.within(host, async () => (await doodlesOf(host))[0]?.drawing === true, 3000, 'the host’s stroke in flight')
            await t.within(peer, async () => (await doodlesOf(peer))[0]?.drawing === true, 3000, 'the peer’s stroke in flight')
            await t.shots('drawing at once')
            await Promise.all([host.mouse.up(), peer.mouse.up()])
        }
        await strokesShown(t, host, 3, 'the host shows three strokes')
        await strokesShown(t, peer, 3, 'the peer shows three strokes')
        await t.settled([host, peer])
        const hostSees = (await doodlesOf(host))[0]?.strokes ?? []
        const peerSees = (await doodlesOf(peer))[0]?.strokes ?? []
        t.eq(peerSees, hostSees, 'the same three strokes, in the same order, on both sides')
        t.eq(new Set(hostSees.map((k) => k.split('/')[0])).size, 2, 'two authors among them')
        // Made at once: two changes neither of which saw the other, so
        // both replicas hold two heads after the merge.
        const heads = [(await stateOf(host))?.live?.heads, (await stateOf(peer))?.live?.heads]
        t.log(`heads: host ${JSON.stringify(heads[0])}, peer ${JSON.stringify(heads[1])}`)
        t.eq(heads[0], heads[1], 'both replicas at the same heads')
        // Only where both were held at once (Chromium): one after the
        // other (Firefox, above), the host's change may reach the peer
        // before its stroke ends, and the two are then in sequence.
        if (t.browser !== 'firefox') t.eq(heads[0]?.length, 2, 'two heads: the strokes were concurrent changes, merged')
        await t.shots('both strokes')

        t.step('the host’s vault file holds both')
        await t.within(host, async () => pathKeys(await fileOf(host, file)).length === 3, 10_000, 'the file holds the three strokes')
        t.eq(pathKeys(await fileOf(host, file)), hostSees, 'the file’s strokes are the drawn ones')

        t.step('the peer reloads: both strokes')
        await peer.reload({ waitUntil: 'domcontentloaded' })
        await ready(peer, { withText: true })
        await liveOn(t, peer)
        await strokesShown(t, peer, 3, 'the peer shows the three strokes after its reload')
        t.eq((await doodlesOf(peer))[0]?.strokes, hostSees, 'the same strokes')
        await t.shots('peer reloaded')

        t.step('the host reloads: both strokes')
        await host.reload({ waitUntil: 'domcontentloaded' })
        await ready(host, { withText: true })
        await onNote(host, name)
        await strokesShown(t, host, 3, 'the host shows the three strokes after its reload')
        t.eq((await doodlesOf(host))[0]?.strokes, hostSees, 'the same strokes')
        await liveOn(t, host)
        await t.settled([host, peer])
        await t.shots('host reloaded')

        t.step('the peer’s Undo takes its own stroke, not the host’s')
        const peerKey = hostSees.find((k) => !k.startsWith(hostSees[0].split('/')[0]))
        await peer.locator('.ezco-mde-doodle-sheet').first().focus()
        await peer.keyboard.press('Control+KeyZ')
        await strokesShown(t, peer, 2, 'the peer shows two strokes')
        await strokesShown(t, host, 2, 'the host shows two strokes')
        await t.settled([host, peer])
        t.eq((await doodlesOf(host))[0]?.strokes, hostSees.filter((k) => k !== peerKey), 'the host’s two strokes are left, on the host')
        t.eq((await doodlesOf(peer))[0]?.strokes, hostSees.filter((k) => k !== peerKey), 'and on the peer')
        await t.within(host, async () => pathKeys(await fileOf(host, file)).length === 2, 10_000, 'the file follows')
        await t.shots('peer undid')
    },
})

// ------------------------------------------------------------------------------
// Item 3, the other order: the note shared and live first, the doodle made
// in it then (the sharer's `/doodle`, its file the sharer's own new file,
// written by the live writer), both drawing, the file holding both.
// ------------------------------------------------------------------------------

scenarios.push({
    name: 'accept-doodle-3-made-while-live',
    tags: ['accept', 'doodle', 'accept-doodle', 'item-3', 'live'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        await liveOn(t, host)
        await liveOn(t, peer)
        t.step('the host makes a doodle at the end of the shared note')
        await typeAt(host, host.locator('.ezco-mde-body p').filter({ hasText: /\S/ }).last(), '')
        await host.keyboard.press('Enter')
        const file = await makeDoodle(t, host)
        await t.within(peer, async () => (await doodlesOf(peer)).length === 1, 10_000, 'the peer shows the doodle')
        t.step('each draws a stroke')
        await stroke(host, [0.1, 0.3], [0.4, 0.3])
        await stroke(peer, [0.6, 0.6], [0.9, 0.7])
        await strokesShown(t, host, 2, 'the host shows both strokes')
        await strokesShown(t, peer, 2, 'the peer shows both strokes')
        await t.settled([host, peer])
        const strokes = (await doodlesOf(host))[0]?.strokes ?? []
        t.eq((await doodlesOf(peer))[0]?.strokes, strokes, 'the same strokes on both sides')
        t.step('the file in the host’s vault, written by the live writer')
        await t.within(host, async () => pathKeys(await fileOf(host, file)).length === 2, 10_000, 'the file holds both strokes')
        t.eq(pathKeys(await fileOf(host, file)), strokes, 'the file’s strokes are the drawn ones')
        t.expect(!(await host.locator('.ezco-mde-file-proposal').count()), 'no proposal: the sharer’s own new file')
        await t.shots('both drew')
    },
})

// ------------------------------------------------------------------------------
// Item 3: a commenter who draws. Refused with a word: a commenter's stroke
// is not held as a suggestion (a drawing has no text a person reads to
// judge it by; m4-doodle.md). Nothing changes on either side.
// ------------------------------------------------------------------------------

scenarios.push({
    name: 'accept-doodle-3-commenter-refused',
    tags: ['accept', 'doodle', 'accept-doodle', 'item-3', 'live'],
    async run(t) {
        const host = await t.host()
        const id = fresh()
        const name = `doodle-comment-${id}.md`
        await newNote(t, host, name, `# Look ${id}`)
        const file = await makeDoodle(t, host)
        await stroke(host, [0.1, 0.5], [0.9, 0.5])
        await strokesShown(t, host, 1, 'the host’s stroke')
        await idle(host)
        t.step('shared to comment, the peer joins')
        const link = await shareNote(host, 'comment')
        await host.keyboard.press('Escape')
        const peer = await t.peer()
        await joinByToolbar(peer, link)
        await liveOn(t, peer)
        await strokesShown(t, peer, 1, 'the commenter sees the stroke')
        await t.settled([host, peer])

        t.step('the commenter draws: refused, said in the doodle')
        const before = (await doodlesOf(host))[0]?.strokes
        await stroke(peer, [0.2, 0.2], [0.7, 0.8])
        await t.within(peer, async () => /edit rights/.test((await doodlesOf(peer))[0]?.refused ?? ''), 5000, 'the refusal said')
        t.expect(await peer.locator('.ezco-mde-doodle-notice').isVisible(), 'the refusal shows under the sheet')
        await t.shots('refused')
        await t.settled([host, peer])
        t.eq((await doodlesOf(peer))[0]?.strokes, before, 'the commenter’s sheet is unchanged')
        t.eq((await doodlesOf(host))[0]?.strokes, before, 'the host’s too')
        t.eq((await stateOf(host))?.live?.suggestions?.held ?? 0, 0, 'no suggestion reached the host')
        t.eq(pathKeys(await fileOf(host, file)), before, 'the file is unchanged')
    },
})

// The alias in the menu: `/draw` offers Doodle (item 2), checked here as
// the menu shows it; the slash-commands suite checks the filter.
scenarios.push({
    name: 'accept-doodle-2-draw-alias-menu',
    tags: ['accept', 'doodle', 'accept-doodle', 'item-2'],
    async run(t) {
        const host = await t.host()
        await newNote(t, host, `doodle-alias-${fresh()}.md`, 'Alias')
        await typeKeys(host, '/draw')
        await menuShown(host, 'Doodle')
        await t.shots('menu')
        await host.keyboard.press('Escape')
    },
})

// ------------------------------------------------------------------------------
// Critic cases (the SVG attack). A peer on an edit link controls its own
// client: what matters is the bytes that reach the host's page, so the
// peer writes them as a person would (a fence typed, its text pasted) or,
// for the doodle's hidden text, as a hostile client would (a change to its
// own note, which live mode carries to the host). The host's page must run
// none of it: `window.__pwned` stays unset.
// ------------------------------------------------------------------------------

/** Until `selector` matches inside the host's code window named `file`. */
const windowNamed = (page, file) =>
    page.evaluate((f) => [...document.querySelectorAll('.ezco-mde-body .cm-editor[data-fence]')].find((w) => w.querySelector('.cm-toolbar-input')?.value === f || w.querySelector('[data-file]')?.dataset.file === f) ? true : false, file)

/** `file` opened by the title bar, until it is the file shown and drawn
 *  (its preview, or its text). */
async function opened(t, page, file) {
    await openFile(page, file)
    await t.within(page, async () => (await stateOf(page))?.file?.path === file, 10_000, `${file} open`)
    await idle(page)
    await t.within(page, () => page.evaluate(() => !!document.querySelector('.cm-svg-preview svg, .cm-content')), 10_000, 'the file drawn')
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
    t.log(`opened ${file}: preview ${await page.evaluate(() => document.querySelectorAll('.cm-svg-preview svg').length)}, __pwned ${await page.evaluate(() => window.__pwned)}`)
}

scenarios.push({
    name: 'accept-doodle-critic-svg-fence-script',
    tags: ['accept', 'doodle', 'accept-doodle', 'critic', 'live', 'security'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        await liveOn(t, host)
        await liveOn(t, peer)
        const file = `evil-${fresh()}.svg`
        const payload = '<svg xmlns="http://www.w3.org/2000/svg"><image href="x" onerror="window.__pwned=1"/></svg>'
        t.step(`the peer types a fence named ${file}, pastes the SVG into it`)
        await typeAt(peer, peer.locator('.ezco-mde-body p').filter({ hasText: /\S/ }).last(), '')
        await peer.keyboard.press('Enter')
        await typeKeys(peer, '```')
        await t.within(peer, () => peer.evaluate(() => !!document.activeElement?.classList.contains('cm-toolbar-input')), 5000, 'the fence’s field focused')
        await typeKeys(peer, file)
        await t.within(peer, () => peer.evaluate((n) => [...document.querySelectorAll('.cm-search-result-label')].some((row) => row.textContent.includes(n)), file), 10_000, `the dropdown to offer ${file}`)
        await peer.keyboard.press('Enter')
        await t.within(peer, () => peer.evaluate(() => !!document.activeElement?.classList.contains('cm-content') && !!document.activeElement.closest('.cm-editor[data-fence]')), 5000, 'the caret in the code')
        await peer.keyboard.insertText(payload)
        await idle(peer)
        await t.settled([host, peer])
        await t.within(host, () => windowNamed(host, file), 10_000, `the host draws the window of ${file}`)
        t.expect((await markdownOf(host)).includes('onerror="window.__pwned=1"'), 'the payload reached the host’s note')
        await idle(host)
        await host.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
        await t.shots('svg fence')
        const imported = await host.evaluate(() => document.querySelectorAll('.ezco-mde-body image[onerror], .ezco-mde-body svg [onerror]').length)
        t.log(`host: elements with onerror in the page ${imported}, __pwned ${await host.evaluate(() => window.__pwned)}`)
        t.eq(imported, 0, 'no element of the peer’s SVG carries its event attribute into the host’s page')
        t.eq(await host.evaluate(() => window.__pwned ?? null), null, 'the peer’s SVG ran nothing on the host’s page')

        t.step('the host accepts the file it is offered: its window shows it from the vault')
        const proposal = host.locator(`.ezco-mde-file-proposal[data-file="${file}"] .is-accept`)
        if (await proposal.count()) await proposal.click()
        await t.within(host, () => fileOf(host, file).then((f) => f === payload), 10_000, `${file} in the host’s vault`)
        await idle(host)
        await host.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
        t.eq(await host.evaluate(() => document.querySelectorAll('.ezco-mde-body [onerror]').length), 0, 'still no event attribute in the host’s page')
        t.eq(await host.evaluate(() => window.__pwned ?? null), null, 'still nothing ran on the host’s page')

        t.step('later, the host opens the file the peer wrote, by the title bar')
        await opened(t, host, file)
        await t.shots('file opened')
        t.eq(await host.evaluate(() => document.querySelectorAll('[onerror]').length), 0, 'no event attribute in the host’s page with the file open')
        t.eq(await host.evaluate(() => window.__pwned ?? null), null, 'nothing ran on the host’s page with the file open')
    },
})

scenarios.push({
    name: 'accept-doodle-critic-hostile-doodle-file',
    tags: ['accept', 'doodle', 'accept-doodle', 'critic', 'live', 'security'],
    async run(t) {
        const host = await t.host()
        const id = fresh()
        const name = `doodle-hostile-${id}.md`
        await newNote(t, host, name, `# Hostile ${id}`)
        const file = await makeDoodle(t, host)
        await stroke(host, [0.1, 0.5], [0.9, 0.5])
        await strokesShown(t, host, 1, 'the host’s stroke')
        await idle(host)
        const link = await shareNote(host, 'edit')
        await host.keyboard.press('Escape')
        const peer = await t.peer()
        await joinByToolbar(peer, link)
        await liveOn(t, host)
        await liveOn(t, peer)
        await strokesShown(t, peer, 1, 'the peer sees the host’s stroke')
        await t.settled([host, peer])

        t.step('the peer draws: the host’s sheet is patched, not drawn again (nothing flashes)')
        await host.evaluate(() => {
            const box = document.querySelector('.ezco-mde-doodle')
            window.__sheet = { box, sheet: box.querySelector('.ezco-mde-doodle-sheet'), first: box.querySelector('.ezco-mde-doodle-sheet g > path'), removed: 0 }
            new MutationObserver((records) => {
                for (const r of records) window.__sheet.removed += [...r.removedNodes].filter((n) => n.nodeType === 1).length
            }).observe(box, { childList: true, subtree: true })
        })
        await stroke(peer, [0.3, 0.2], [0.6, 0.8])
        await strokesShown(t, host, 2, 'the host shows the peer’s stroke')
        await idle(host)
        const kept = await host.evaluate(() => {
            const now = document.querySelector('.ezco-mde-doodle')
            return { box: now === window.__sheet.box, sheet: now?.querySelector('.ezco-mde-doodle-sheet') === window.__sheet.sheet, first: window.__sheet.first.isConnected, removed: window.__sheet.removed }
        })
        t.log(`host sheet across the peer's stroke ${JSON.stringify(kept)}`)
        t.eq(kept, { box: true, sheet: true, first: true, removed: 0 }, 'the same sheet and stroke elements, none removed')

        t.step('a hostile client: lines with event attributes, javascript: and markup written into the doodle’s text')
        const lines = [
            '<path data-author="evil" data-t="1" onload="window.__pwned=2" stroke="url(javascript:window.__pwned=3)" stroke-width="5" d="M10 10L300 300"/>',
            '<path data-author="evil" data-t="2" d="M10 10L20 20&quot; onmouseover=&quot;window.__pwned=8"/>',
            '<path data-author="evil&quot; onload=&quot;window.__pwned=9" data-t="4" d="M0 0L9 9"/>',
            '<image href="x" onerror="window.__pwned=4"/>',
            '<script>window.__pwned=5</script>',
            '<foreignObject><img xmlns="http://www.w3.org/1999/xhtml" src="x" onerror="window.__pwned=6"/></foreignObject>',
            '<a href="javascript:window.__pwned=7"><path data-author="evil" data-t="3" d="M400 50L500 60"/></a>',
            '<use href="https://example.invalid/x.svg#a"/>',
        ].join('\n') + '\n'
        await peer.evaluate((text) => {
            const editor = window.editor
            let at = null
            editor.state.doc.descendants((node, pos) => {
                if (at === null && node.type.name === 'ezcodeBlock' && node.attrs.language === 'doodle') {
                    const body = node.textContent
                    at = pos + 1 + body.lastIndexOf('</svg>')
                }
            })
            editor.view.dispatch(editor.state.tr.insertText(text, at))
        }, lines)
        await idle(peer)
        await t.settled([host, peer])
        await t.within(host, async () => (await doodlesOf(host))[0]?.strokes.length === 4, 10_000, 'the host draws the strokes it can take')
        const strokes = (await doodlesOf(host))[0]?.strokes
        t.log(`host strokes ${JSON.stringify(strokes)}`)
        t.expect(strokes.includes('evil/1') && strokes.includes('evil/3'), 'the plain-data strokes drawn, nothing else')
        await idle(host)
        await host.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
        await t.shots('hostile lines')
        const sheet = await host.evaluate(() => {
            const s = document.querySelector('.ezco-mde-doodle-sheet')
            return {
                foreign: s.querySelectorAll('image, script, foreignObject, a, use').length,
                attrs: [...s.querySelectorAll('path')].flatMap((p) => [...p.attributes].map((a) => a.name)).filter((n) => /^on|href/.test(n)),
                styles: [...s.querySelectorAll('path')].map((p) => p.style.stroke).filter((v) => /url|javascript/.test(v)),
                anywhere: document.querySelectorAll('.ezco-mde-body [onerror], .ezco-mde-body [onload], .ezco-mde-body script').length,
            }
        })
        t.log(`host sheet ${JSON.stringify(sheet)}`)
        t.eq(sheet, { foreign: 0, attrs: [], styles: [], anywhere: 0 }, 'the host’s sheet holds paths alone, no event, href or url()')
        t.eq(await host.evaluate(() => window.__pwned ?? null), null, 'nothing ran on the host’s page')
        t.eq(await peer.evaluate(() => window.__pwned ?? null), null, 'nor on the peer’s')

        t.step('the host reloads: the file is read back, nothing runs')
        await t.within(host, async () => String(await fileOf(host, file)).includes('evil'), 10_000, 'the live writer wrote the file')
        // Fix round: the writer keeps the sheet and its strokes alone.
        t.expect(!/onerror|onload|onmouseover|javascript|foreignObject|<image|<script|<use|<a /.test(String(await fileOf(host, file))), 'the host’s file holds no line the peer wrote but its strokes')
        await host.reload({ waitUntil: 'domcontentloaded' })
        await ready(host, { withText: true })
        await onNote(host, name)
        await strokesShown(t, host, 4, 'the strokes drawn again after the reload')
        await idle(host)
        t.eq(await host.evaluate(() => window.__pwned ?? null), null, 'nothing ran on the host’s page after the reload')

        t.step('the host opens the doodle’s file itself, by the title bar')
        await opened(t, host, file)
        await t.shots('file opened')
        t.eq(await host.evaluate(() => document.querySelectorAll('[onerror], [onload]').length), 0, 'no event attribute in the host’s page with the file open')
        t.eq(await host.evaluate(() => window.__pwned ?? null), null, 'nothing ran on the host’s page with the file open')
    },
})

// ==============================================================================
// The acceptance pass (2026-11-04): the item as the maintainer wrote it, by
// someone who has not read the code, and three neighbours. Each case does
// what a person does (the slash menu, the pointer, the title bar, a share
// link pasted into the other browser) and asserts what they would see.
// ==============================================================================

/** The undo control under a sheet, found by its name as a person reads it. */
const undoButton = (page, index = 0) =>
    page.locator('.ezco-mde-doodle').nth(index).locator('button[title*="ndo"], button[aria-label*="ndo"]').first()

/** The SVG file shown by the title bar's open, as a picture: how many
 *  strokes it draws (null while no picture is drawn). */
const previewPaths = (page) => page.evaluate(() => {
    const svg = document.querySelector('.cm-svg-preview svg, .cm-svg-preview img')
    if (!svg) return null
    return svg.tagName === 'IMG' ? -1 : svg.querySelectorAll('path').length
})

/** `file` opened from the title bar as a person does it: its name typed
 *  (the end of it, as the tab shows), then a press on the row that names
 *  the file (the first row is "Create new file" for a name typed whole:
 *  Enter there makes an empty file of that name, not the one wanted). */
async function openByRow(t, page, file) {
    const base = file.split('/').pop()
    const field = page.locator('.mac-titlebar .cm-toolbar-input').first()
    await field.click()
    await page.keyboard.press('Control+KeyA')
    await typeKeys(page, base)
    const row = page.locator('.cm-search-result-label').filter({ hasText: file }).filter({ hasNotText: /Create|Save as|Rename/ }).first()
    const offered = await t.within(page, async () => (await row.count()) > 0, 8000, `the title bar offers ${file}`)
    await t.shot(page, 'title bar offers the file')
    if (offered === false || !(await row.count())) return false
    await row.click()
    return true
}

/** The colour a CSS variable resolves to in the note, as `rgb(…)`. */
const cssColour = (page, variable) => page.evaluate((v) => {
    const probe = document.createElement('span')
    probe.style.color = `var(${v})`
    document.querySelector('.ezco-mde-body').append(probe)
    const c = getComputedStyle(probe).color
    probe.remove()
    return c
}, variable)

/** Relative luminance of `rgb(r, g, b)`, 0 (black) to 1 (white). */
const luminance = (rgb) => {
    const [r, g, b] = (String(rgb).match(/\d+(\.\d+)?/g) ?? [0, 0, 0]).slice(0, 3).map(Number)
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
}

// ------------------------------------------------------------------------------
// The item, part 1: `/doodle`, draw, undo (the button and Ctrl+Z), reload,
// the file in the vault opened from the title bar.
// ------------------------------------------------------------------------------

scenarios.push({
    name: 'accept-dd-doodle-draw-undo-reload-open',
    tags: ['accept', 'accept-doodle', 'accept-dd'],
    async run(t) {
        const host = await t.host()
        const id = fresh()
        const name = `dd-sketch-${id}.md`
        t.step('a new note, /doodle under its title')
        await newNote(t, host, name, `# Garden plan ${id}`)
        const file = await makeDoodle(t, host, 'doodle')
        t.log(`file ${file}`)
        t.expect(/\.svg$/.test(file ?? ''), `the doodle names an SVG file (${file})`)
        await t.shots('made')

        t.step('three strokes: ink, then blue thick, then red')
        await stroke(host, [0.1, 0.8], [0.3, 0.2])
        await strokesShown(t, host, 1, 'the first stroke')
        await host.locator('.ezco-mde-doodle-ink[data-ink="blue"]').click()
        const widths = host.locator('.ezco-mde-doodle button').filter({ hasNot: host.locator('.ezco-mde-doodle-ink') })
        t.log(`buttons under the sheet: ${await widths.count()}`)
        await stroke(host, [0.35, 0.5], [0.65, 0.5])
        await strokesShown(t, host, 2, 'the second stroke')
        await host.locator('.ezco-mde-doodle-ink[data-ink="red"]').click()
        await stroke(host, [0.7, 0.2], [0.9, 0.8])
        await strokesShown(t, host, 3, 'the third stroke')
        await idle(host)
        const three = (await doodlesOf(host))[0].strokes
        await t.shots('three strokes')

        t.step('Undo by the button under the sheet')
        t.expect(await undoButton(host).count() > 0, 'an Undo button under the sheet')
        if (await undoButton(host).count()) await undoButton(host).click()
        await strokesShown(t, host, 2, 'two strokes after the Undo button')
        t.eq((await doodlesOf(host))[0]?.strokes, three.slice(0, 2), 'the red one went')

        t.step('Undo by Ctrl+Z, right after a new stroke')
        await stroke(host, [0.8, 0.1], [0.95, 0.15])
        await strokesShown(t, host, 3, 'a new stroke')
        await host.keyboard.press('Control+KeyZ')
        await strokesShown(t, host, 2, 'Ctrl+Z took it away')
        t.eq((await doodlesOf(host))[0]?.strokes, three.slice(0, 2), 'the two first strokes left')
        await idle(host)
        await t.within(host, async () => pathKeys(await fileOf(host, file)).length === 2, 10_000, 'the vault file holds the two strokes')
        t.expect(!/<path/.test((await markdownOf(host)).split(file)[0]), 'nothing of the drawing before the fence in the note')
        await t.shots('undone')

        t.step('reload: the drawing is back')
        await host.reload({ waitUntil: 'domcontentloaded' })
        await ready(host, { withText: true })
        await onNote(host, name)
        await strokesShown(t, host, 2, 'two strokes after the reload')
        t.eq((await doodlesOf(host))[0]?.strokes, three.slice(0, 2), 'the same two strokes')
        await t.shots('reloaded')

        t.step('the file opened from the title bar: a picture of the two strokes')
        await openByRow(t, host, file)
        await t.within(host, async () => (await stateOf(host))?.file?.path === file, 10_000, `${file} open`)
        await idle(host)
        await t.within(host, async () => (await previewPaths(host)) !== null, 10_000, 'the SVG drawn as a picture')
        const shown = await previewPaths(host)
        t.log(`preview paths ${shown}`)
        t.expect(shown === 2 || shown === -1, `the picture holds the two strokes (${shown})`)
        await t.shots('file opened')

        t.step('back to the note by the title bar: still two strokes')
        await onNote(host, name)
        await strokesShown(t, host, 2, 'two strokes in the note again')
    },
})

// ------------------------------------------------------------------------------
// The item, part 2: `/draw` on the host, a share to edit, two peers drawing
// at the same time. Playwright's Firefox has one pointer across the pages
// of a browser (the harness's limit, found by the builder): there the two
// strokes are drawn one after the other with no wait between.
// ------------------------------------------------------------------------------

scenarios.push({
    name: 'accept-dd-draw-two-peers-at-once',
    tags: ['accept', 'accept-doodle', 'accept-dd', 'live'],
    async run(t) {
        const host = await t.host()
        const id = fresh()
        const name = `dd-pair-${id}.md`
        t.step('the host: a note, /draw')
        await newNote(t, host, name, `# Floor plan ${id}`)
        const file = await makeDoodle(t, host, 'draw')
        t.expect(/\.svg$/.test(file ?? ''), `/draw made a doodle (${file})`)
        await t.shots('drawn by /draw')

        t.step('shared to edit, the peer pastes the link')
        const link = await shareNote(host, 'edit')
        await host.keyboard.press('Escape')
        const peer = await t.peer()
        await joinByToolbar(peer, link)
        await liveOn(t, host)
        await liveOn(t, peer)
        await t.within(peer, async () => (await doodlesOf(peer)).length === 1, 10_000, 'the peer sees the doodle')
        await t.settled([host, peer])
        await t.shots('joined')

        t.step('both draw twice, at the same time where the harness allows')
        for (const [a, b] of [[[[0.1, 0.2], [0.4, 0.8]], [[0.6, 0.8], [0.9, 0.2]]], [[[0.1, 0.5], [0.45, 0.5]], [[0.55, 0.5], [0.9, 0.5]]]]) {
            if (t.browser === 'firefox') {
                await stroke(host, ...a)
                await stroke(peer, ...b)
            } else {
                await stroke(host, ...a, { hold: true, steps: 20 })
                await stroke(peer, ...b, { hold: true, steps: 20 })
                await Promise.all([host.mouse.up(), peer.mouse.up()])
            }
        }
        await strokesShown(t, host, 4, 'the host shows four strokes')
        await strokesShown(t, peer, 4, 'the peer shows four strokes')
        await t.settled([host, peer])
        const hostSees = (await doodlesOf(host))[0]?.strokes ?? []
        t.eq((await doodlesOf(peer))[0]?.strokes, hostSees, 'the same strokes in the same order on both sides')
        t.eq(new Set(hostSees.map((k) => k.split('/')[0])).size, 2, 'two authors')
        const drawnHost = await host.evaluate(() => document.querySelectorAll('.ezco-mde-doodle-sheet g > path').length)
        const drawnPeer = await peer.evaluate(() => document.querySelectorAll('.ezco-mde-doodle-sheet g > path').length)
        t.eq([drawnHost, drawnPeer], [4, 4], 'four strokes drawn on each page')
        await t.shots('both drew')

        t.step('the host’s vault file holds all four')
        await t.within(host, async () => pathKeys(await fileOf(host, file)).length === 4, 10_000, 'the file holds four strokes')
        t.eq(pathKeys(await fileOf(host, file)), hostSees, 'the file’s strokes are the drawn ones')

        t.step('the host undoes: only its own last stroke goes, on both sides')
        // The host's own key (doodle.ts's author: the device key's start),
        // not the first stroke's: two strokes made at once are ordered by
        // actor, so the first may be the peer's (fix round 2).
        const hostKey = await host.evaluate(() => window.editor.storage.share.options.device.id.replace(/[^\w-]/g, '').slice(0, 12))
        const hostLast = [...hostSees].reverse().find((k) => k.startsWith(hostKey + '/'))
        await host.locator('.ezco-mde-doodle-sheet').first().focus()
        await host.keyboard.press('Control+KeyZ')
        await strokesShown(t, host, 3, 'three on the host')
        await strokesShown(t, peer, 3, 'three on the peer')
        await t.settled([host, peer])
        t.eq((await doodlesOf(peer))[0]?.strokes, hostSees.filter((k) => k !== hostLast), 'the host’s last stroke went, the peer’s stay')
        await t.shots('host undid')
    },
})

// ------------------------------------------------------------------------------
// The item, part 3: a commenter drawing. The README says no tools and a
// word on a press; the drawing unchanged on both sides.
// ------------------------------------------------------------------------------

scenarios.push({
    name: 'accept-dd-commenter-draws',
    tags: ['accept', 'accept-doodle', 'accept-dd', 'live'],
    async run(t) {
        const host = await t.host()
        const id = fresh()
        await newNote(t, host, `dd-review-${id}.md`, `# Review ${id}`)
        const file = await makeDoodle(t, host)
        await stroke(host, [0.2, 0.2], [0.8, 0.8])
        await strokesShown(t, host, 1, 'the host’s stroke')
        await idle(host)
        const link = await shareNote(host, 'comment')
        await host.keyboard.press('Escape')
        const peer = await t.peer()
        await joinByToolbar(peer, link)
        await liveOn(t, peer)
        await strokesShown(t, peer, 1, 'the commenter sees the drawing')
        await t.settled([host, peer])
        t.step('the commenter sees no tools')
        const tools = await peer.locator('.ezco-mde-doodle-ink:visible').count()
        t.eq(tools, 0, 'no inks shown to a commenter')
        t.eq(await undoButton(peer).filter({ visible: true }).count(), 0, 'no Undo shown to a commenter')
        t.step('the commenter draws anyway')
        await stroke(peer, [0.1, 0.9], [0.9, 0.1])
        await t.within(peer, async () => !!(await doodlesOf(peer))[0]?.refused, 5000, 'a refusal said')
        const notice = peer.locator('.ezco-mde-doodle-notice')
        t.expect(await notice.isVisible(), 'the refusal shows')
        t.log(`notice: ${await notice.textContent().catch(() => null)}`)
        await peer.keyboard.press('Control+KeyZ')
        await t.settled([host, peer])
        t.eq((await doodlesOf(peer))[0]?.strokes.length, 1, 'the commenter’s sheet unchanged (and Ctrl+Z took nothing)')
        t.eq((await doodlesOf(host))[0]?.strokes.length, 1, 'the host’s unchanged')
        t.eq(pathKeys(await fileOf(host, file)).length, 1, 'the file unchanged')
        await t.shots('refused')
    },
})

// ------------------------------------------------------------------------------
// Neighbour 1: two doodles in one note (`/doodle`, then `/draw` lower):
// each its own file; Undo in the second leaves the first; a reload keeps
// both.
// ------------------------------------------------------------------------------

scenarios.push({
    name: 'accept-dd-n-two-doodles-one-note',
    tags: ['accept', 'accept-doodle', 'accept-dd', 'neighbour'],
    async run(t) {
        const host = await t.host()
        const id = fresh()
        const name = `dd-two-${id}.md`
        await newNote(t, host, name, `# Two sketches ${id}`)
        await makeDoodle(t, host, 'doodle')
        await stroke(host, [0.1, 0.1], [0.5, 0.9], { index: 0 })
        await strokesShown(t, host, 1, 'a stroke in the first')
        t.step('a line under the first doodle, then /draw')
        // Below the doodle: a press on the note under it, as a person would
        // do; then a paragraph and the slash command.
        const first = (await doodlesOf(host))[0]?.file
        t.log(`the note's end: ${JSON.stringify((await markdownOf(host)).slice(-40))}`)
        const box = await host.locator('.ezco-mde-doodle').first().boundingBox()
        await host.mouse.click(box.x + 40, box.y + box.height + 30)
        await idle(host)
        const focus = await host.evaluate(() => ({ cls: document.activeElement?.className, inBody: !!document.activeElement?.classList.contains('ezco-mde-body') }))
        t.log(`focus after the press under the doodle: ${JSON.stringify(focus)}`)
        t.expect(focus.inBody, `a press under the doodle puts the caret in the note (focus: ${focus.cls})`)
        await t.shot(host, 'pressed under the doodle')
        if (!focus.inBody) {
            // Out of the field the press focused (the typing would rename
            // the file), and the second doodle made above the first instead:
            // the end of the title, Enter.
            await host.keyboard.press('Escape')
            await host.keyboard.press('Escape')
            await typeAt(host, host.locator('.ezco-mde-body h1').first(), '')
            await host.keyboard.press('Enter')
        }
        await typeKeys(host, 'Second one:')
        await host.keyboard.press('Enter')
        await slash(host, 'draw', { label: 'Doodle' })
        await t.within(host, async () => (await doodlesOf(host)).length === 2, 10_000, 'two doodles in the note')
        await idle(host)
        const files = (await doodlesOf(host)).map((d) => d.file)
        t.log(`files ${JSON.stringify(files)}`)
        t.expect(files.length === 2 && files[0] !== files[1], 'each doodle its own file')
        // By file, not by place: the second may stand above the first.
        const second = files.find((f) => f !== first)
        const at = (f) => doodlesOf(host).then((ds) => ds.findIndex((d) => d.file === f))
        const ix = await at(second)
        await stroke(host, [0.3, 0.3], [0.7, 0.3], { index: ix })
        await stroke(host, [0.3, 0.6], [0.7, 0.6], { index: ix })
        await t.within(host, async () => (await doodlesOf(host))[ix]?.strokes.length === 2, 10_000, 'two strokes in the second')
        await t.shots('two doodles')
        t.step('Undo in the second')
        await host.keyboard.press('Control+KeyZ')
        await t.within(host, async () => (await doodlesOf(host))[ix]?.strokes.length === 1, 10_000, 'one stroke left in the second')
        t.eq((await doodlesOf(host))[await at(first)]?.strokes.length, 1, 'the first untouched')
        await idle(host)
        await t.within(host, async () => pathKeys(await fileOf(host, second)).length === 1 && pathKeys(await fileOf(host, first)).length === 1, 10_000, 'each file one stroke')
        t.step('reload')
        await host.reload({ waitUntil: 'domcontentloaded' })
        await ready(host, { withText: true })
        await onNote(host, name)
        await t.within(host, async () => (await doodlesOf(host)).map((d) => d.strokes.length).join() === '1,1', 10_000, 'both doodles, one stroke each, after the reload')
        await t.shots('reloaded')
    },
})

// ------------------------------------------------------------------------------
// Neighbour 2: the peer opens the doodle's file from its own title bar
// (the README: a share of the note takes the doodle's file with it).
// ------------------------------------------------------------------------------

scenarios.push({
    name: 'accept-dd-n-peer-opens-file',
    tags: ['accept', 'accept-doodle', 'accept-dd', 'neighbour', 'live'],
    async run(t) {
        const host = await t.host()
        const id = fresh()
        await newNote(t, host, `dd-shared-${id}.md`, `# Shared sketch ${id}`)
        const file = await makeDoodle(t, host)
        await stroke(host, [0.1, 0.5], [0.9, 0.5])
        await stroke(host, [0.5, 0.1], [0.5, 0.9])
        await strokesShown(t, host, 2, 'two strokes')
        await idle(host)
        const link = await shareNote(host, 'edit')
        await host.keyboard.press('Escape')
        const peer = await t.peer()
        await joinByToolbar(peer, link)
        await liveOn(t, peer)
        await strokesShown(t, peer, 2, 'the peer sees both')
        await t.settled([host, peer])
        t.step('the peer opens the SVG from its title bar')
        const offered = await openByRow(t, peer, file)
        if (offered) {
            await t.within(peer, async () => (await previewPaths(peer)) !== null, 10_000, 'the peer sees the file as a picture')
            const n = await previewPaths(peer)
            t.log(`peer preview paths ${n}`)
            t.expect(n === 2 || n === -1, `the picture holds the two strokes (${n})`)
        }
        await t.shots('peer opened file')
    },
})

// ------------------------------------------------------------------------------
// Neighbour 3: the dark theme. The ink follows the theme (README): a stroke
// in the chrome's ink must read on the dark sheet, light on dark.
// ------------------------------------------------------------------------------

scenarios.push({
    name: 'accept-dd-n-dark-ink',
    tags: ['accept', 'accept-doodle', 'accept-dd', 'neighbour'],
    async run(t) {
        const host = await t.host()
        const id = fresh()
        await newNote(t, host, `dd-dark-${id}.md`, `# Night sketch ${id}`)
        await makeDoodle(t, host)
        await stroke(host, [0.1, 0.3], [0.9, 0.3])
        await host.locator('.ezco-mde-doodle-ink[data-ink="amber"]').click()
        await stroke(host, [0.1, 0.7], [0.9, 0.7])
        await strokesShown(t, host, 2, 'two strokes')
        t.step('the theme turned dark by the title bar’s ☾')
        await host.locator('.theme-toggle button[aria-label="Dark"]').click()
        await t.within(host, async () => luminance(await cssColour(host, '--ezco-mde-fg')) > 0.5, 5000, 'the chrome’s ink is light')
        await host.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
        const look = await host.evaluate(() => {
            const sheet = document.querySelector('.ezco-mde-doodle-sheet')
            let el = sheet, bg = 'rgba(0, 0, 0, 0)'
            while (el && /rgba\(0, 0, 0, 0\)|transparent/.test(bg)) { bg = getComputedStyle(el).backgroundColor; el = el.parentElement }
            const paths = [...sheet.querySelectorAll('g > path')]
            return { bg, strokes: paths.map((p) => getComputedStyle(p).stroke) }
        })
        t.log(`dark: ${JSON.stringify(look)}`)
        t.expect(luminance(look.bg) < 0.35, `the sheet is dark (${look.bg})`)
        t.expect(luminance(look.strokes[0]) > 0.6, `the ink stroke reads light on it (${look.strokes[0]})`)
        t.eq(look.strokes[1], await cssColour(host, '--ezco-mde-warning'), 'amber is the theme’s warning colour')
        await t.shots('dark')
    },
})
