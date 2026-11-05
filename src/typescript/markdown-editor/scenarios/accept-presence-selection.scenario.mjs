// SPDX-License-Identifier: AGPL-3.0-only
// ==============================================================================
// Mission 4, stream presence-selection (B3): peers' selected ranges, and a
// footnote from the selection menu, one matrix
// ==============================================================================
//
// 1. "Live editor cursor should render peers' selected ranges (currently
//    doesn't)." Two browsers on `?ws` / `?join&ws`, the link pasted into
//    the title bar; one side selects (Shift+arrows, a drag) in a paragraph,
//    a list item, across blocks, inside a fence; the other side must draw
//    the range where the selector's editor has it. Checked from the test
//    surface: the selector's `live.self` (head and anchor), the other's
//    `live.drawnSelections` (the range read from the drawing, its text, its
//    boxes) and `live.drawnCarets` (the caret still at the head), and the
//    boxes against the other page's own coordinates of the range's ends.
// 2. "`Footnote` ... option within the text selection menu (currently only
//    available as a slash command)."
//
// Every wait is on exposed state (lib.mjs's `idle`, `settled`, `drawn`, the
// test surface), never a sleep. docs/agent-2026-10-26/m4-presence-selection.md
// has the record.

import { clickAt, drawn, fileOpen, frames, idle, joinByToolbar, markdownOf, openFile, selectionRead, sharedPair, stateOf, statusOf, typeAt, typeKeys, waitFor } from './lib.mjs'

// ------------------------------------------------------------------------------
// Helpers
// ------------------------------------------------------------------------------

const fresh = () => Math.random().toString(36).slice(2, 7)

/** The live part of the test surface. */
const liveOf = async (page) => (await stateOf(page))?.live ?? null

/** Joined and live, the live document in. */
async function liveOn(t, page) {
    await t.within(page, async () => /\blive\b/.test((await statusOf(page)) ?? ''), 20_000, 'the status to say live')
    await t.within(page, () => page.evaluate(() => window.editor?.storage.liveSession?.session?.ready === true), 20_000, 'the live document')
}

/** The sharing note's list items. */
const items = (page) => page.locator('.ezco-mde-body ol > li')

/** A new paragraph under the list holding `text`: a click at the end of
 *  the last item, Enter twice (out of the list), the text typed. */
async function paragraphUnderList(t, page, text) {
    for (let attempt = 1; attempt <= 3; attempt++) {
        await typeAt(page, items(page).last().locator('p'), '')
        const atEnd = await page.evaluate(() => {
            const { $head } = window.editor.state.selection
            return $head.parent.isTextblock && $head.parentOffset === $head.parent.content.size && $head.depth > 1
        })
        if (atEnd) break
        t.log(`click ${attempt} at the end of the last item missed`)
    }
    await page.keyboard.press('Enter')
    await drawn(page)
    await page.keyboard.press('Enter')
    await drawn(page)
    if (text) await typeKeys(page, text)
}

/** Whether the focus is in a code block's field, or its code. */
const inField = (page) => page.evaluate(() => !!document.activeElement?.classList.contains('cm-toolbar-input') && !!document.activeElement.closest('.cm-editor[data-fence]'))
const inCode = (page) => page.evaluate(() => !!document.activeElement?.classList.contains('cm-content') && !!document.activeElement.closest('.cm-editor[data-fence]'))

/** "```" typed where the caret is, the field named `name` (Enter once the
 *  dropdown offers it), the code typed line by line. */
async function typeFence(t, page, name, code) {
    await typeKeys(page, '```')
    await t.within(page, inField, 5000, 'the fence’s field to take the focus')
    await typeKeys(page, name)
    await t.within(page, () => page.evaluate((n) => [...document.querySelectorAll('.cm-search-result-label')].some((row) => row.textContent.includes(`"${n}"`) || row.textContent.trim() === n), name), 10_000, `the dropdown to offer ${name}`)
    await page.keyboard.press('Enter')
    if (!(await waitFor(page, inCode, 3000, 'the caret in the code').catch(() => false))) await page.keyboard.press('ArrowDown')
    await t.within(page, inCode, 5000, 'the caret in the code')
    await idle(page)
    for (const [i, line] of code.split('\n').entries()) {
        if (i > 0) {
            await page.keyboard.press('Enter')
            await frames(page)
        }
        await typeKeys(page, line)
    }
    await idle(page)
}

/** The box of `word` (its first occurrence) in `locator`'s own text: its
 *  left and right edges and its line's middle, for a drag over it. */
const wordBox = (locator, word) =>
    locator.evaluate((el, w) => {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
            acceptNode: (n) => (n.parentElement?.closest('[contenteditable="false"]') && el.contains(n.parentElement.closest('[contenteditable="false"]')) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
        })
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
            const at = n.textContent.indexOf(w)
            if (at < 0) continue
            const range = document.createRange()
            range.setStart(n, at)
            range.setEnd(n, at + w.length)
            const r = range.getBoundingClientRect()
            return { left: r.left, right: r.right, y: r.top + r.height / 2 }
        }
        return null
    }, word)

/** A drag from (x1, y1) to (x2, y2), as a hand makes it: pressed, moved in
 *  steps, released, until the editor has read the selection. */
async function drag(page, x1, y1, x2, y2) {
    await page.mouse.move(x1, y1)
    await page.mouse.down()
    await page.mouse.move(x2, y2, { steps: 8 })
    await page.mouse.up()
    await selectionRead(page)
    await frames(page)
}

/** What `page` has selected: the range, and its text as the note has it
 *  (a newline between blocks and between a fence's lines). */
const selectedOf = (page) =>
    page.evaluate(() => {
        const { from, to, head, anchor, empty } = window.editor.state.selection
        return { from, to, head, anchor, empty, text: window.editor.state.doc.textBetween(from, to, '\n') }
    })

/** On `page`, where the range's ends are drawn by the page's own
 *  measures: ProseMirror's `coordsAtPos` in prose, CodeMirror's in a
 *  fence. The x of `from`'s left and of `to`'s right edge. */
const edgesOf = (page, from, to) =>
    page.evaluate(({ from, to }) => {
        const view = window.editor.view
        const x = (pos, side) => {
            const $pos = view.state.doc.resolve(pos)
            if ($pos.parent.type.name === 'ezcodeBlock') {
                const dom = view.nodeDOM($pos.before())
                // CodeMirror's view from its DOM, as `EditorView.findFromDOM`
                // finds it (its content's tile).
                const found = dom?.querySelector?.('.cm-content')?.cmTile?.root?.view ?? null
                const c = found?.coordsAtPos(pos - $pos.start(), side)
                return c ? c.left : null
            }
            return view.coordsAtPos(pos, side).left
        }
        return { from: x(from, 1), to: x(to, -1) }
    }, { from, to })

/**
 * `mover` has made a selection; `other` must draw it: one selection of
 * theirs, over the range the mover has (`from`, `to`), its text the
 * mover's, its first box starting at `from` and its last ending at `to` on
 * the other's page, and their caret still drawn at the head. Then the
 * mover collapses it (ArrowRight in prose, or `collapse`) and the other's
 * drawing of it goes.
 */
async function seenAs(t, mover, other, label, { collapse = 'ArrowRight', expectText = null } = {}) {
    await t.settled([mover, other])
    const mine = await selectedOf(mover)
    t.log(`${label}: the mover has ${JSON.stringify(mine)}`)
    t.expect(!mine.empty, `${label}: the mover has a selection`)
    if (expectText !== null) t.eq(mine.text, expectText, `${label}: the mover selected “${expectText}”`)
    const seen = await t.within(other, async () => {
        const s = (await liveOf(other))?.drawnSelections ?? []
        return s.length === 1 && s[0].from === mine.from && s[0].to === mine.to && s
    }, 6000, `${label}: the other draws the selection over ${mine.from}-${mine.to}`)
    const drawnNow = (await liveOf(other))?.drawnSelections ?? []
    t.log(`${label}: the other draws ${JSON.stringify(drawnNow.map((s) => ({ ...s, rects: s.rects.length })))}`)
    if (seen) {
        const [sel] = seen
        t.eq(sel.text, mine.text, `${label}: the drawn selection covers the mover’s text`)
        t.expect(sel.rects.length > 0, `${label}: drawn in at least one box`)
        const edges = await edgesOf(other, mine.from, mine.to)
        const first = sel.rects[0]
        const last = sel.rects[sel.rects.length - 1]
        if (edges.from !== null) t.expect(Math.abs(first.x - edges.from) <= 1.5, `${label}: the drawing starts at the range’s start (box ${first.x}, position ${edges.from})`)
        if (edges.to !== null) t.expect(Math.abs(last.x + last.width - edges.to) <= 1.5, `${label}: the drawing ends at the range’s end (box ${last.x + last.width}, position ${edges.to})`)
        const carets = (await liveOf(other))?.drawnCarets ?? []
        t.expect(carets.some((c) => c.key === sel.key && c.rect && (c.pos === mine.head)), `${label}: their caret drawn at the head (${mine.head}): ${JSON.stringify(carets.map((c) => ({ key: c.key.slice(0, 6), pos: c.pos, fence: c.fence && [c.fence.line, c.fence.column] })))}`)
    }
    await t.shots(`${label} selected`)
    if (collapse) {
        await mover.keyboard.press(collapse)
        await drawn(mover)
        await t.settled([mover, other])
        t.expect((await selectedOf(mover)).empty, `${label}: the mover’s selection collapsed`)
        await t.within(other, async () => ((await liveOf(other))?.drawnSelections ?? []).length === 0, 6000, `${label}: the other’s drawing of it gone on collapse`)
    }
}

// ------------------------------------------------------------------------------
// The scenarios
// ------------------------------------------------------------------------------

export const scenarios = []

// 1. Peers' selected ranges.

scenarios.push({
    name: 'ps-1-paragraph-shift-arrows',
    tags: ['live', 'presence', 'presence-selection'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        await liveOn(t, peer)
        const word = `alpha${fresh()}`
        t.step('the host writes a paragraph under the list')
        await paragraphUnderList(t, host, `The ${word} word and the rest.`)
        await t.settled([host, peer])
        await t.within(peer, async () => (await markdownOf(peer)).includes(word), 6000, 'the peer has the paragraph')
        t.step('the peer selects “rest” by Shift+ArrowLeft from the end; the host draws it')
        const para = peer.locator('.ezco-mde-body > p', { hasText: word })
        await typeAt(peer, para, '')
        await peer.keyboard.press('ArrowLeft')
        await drawn(peer)
        for (let i = 0; i < 4; i++) await peer.keyboard.press('Shift+ArrowLeft')
        await drawn(peer)
        await seenAs(t, peer, host, 'peer → host, backwards', { collapse: 'ArrowLeft', expectText: 'rest' })
        t.step('the host selects the word forwards by Shift+ArrowRight; the peer draws it')
        const hostPara = host.locator('.ezco-mde-body > p', { hasText: word })
        const box = await wordBox(hostPara, word)
        await host.mouse.click(box.left - 1, box.y)
        await selectionRead(host)
        await host.keyboard.press('Home')
        await drawn(host)
        for (let i = 0; i < 4; i++) await host.keyboard.press('ArrowRight')
        await drawn(host)
        for (let i = 0; i < word.length; i++) await host.keyboard.press('Shift+ArrowRight')
        await drawn(host)
        await seenAs(t, host, peer, 'host → peer, forwards', { expectText: word })
    },
})

scenarios.push({
    name: 'ps-1-list-item-drag',
    tags: ['live', 'presence', 'presence-selection'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        await liveOn(t, peer)
        t.step('the peer drags over “palette” in the first item; the host draws it')
        const peerItem = items(peer).first().locator('p')
        await peerItem.scrollIntoViewIfNeeded()
        let box = await wordBox(peerItem, 'palette')
        await drag(peer, box.left + 0.5, box.y, box.right - 0.5, box.y)
        await seenAs(t, peer, host, 'peer → host, item 1', { expectText: 'palette' })
        t.step('the host drags backwards over “Edit together” in the third item; the peer draws it')
        const hostItem = items(host).nth(2).locator('p')
        await hostItem.scrollIntoViewIfNeeded()
        const left = await wordBox(hostItem, 'Edit')
        box = await wordBox(hostItem, 'together')
        await drag(host, box.right - 0.5, box.y, left.left + 0.5, left.y)
        await seenAs(t, host, peer, 'host → peer, item 3, backwards', { expectText: 'Edit together' })
    },
})

scenarios.push({
    name: 'ps-1-across-blocks',
    tags: ['live', 'presence', 'presence-selection'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        await liveOn(t, peer)
        t.step('the peer selects from near item 2’s end into item 3 by Shift+ArrowDown; the host draws both parts')
        await typeAt(peer, items(peer).nth(1).locator('p'), '')
        // A few characters back from the end, so the range holds text of
        // both blocks (from the very end, it starts where nothing is drawn).
        for (let i = 0; i < 4; i++) await peer.keyboard.press('ArrowLeft')
        await drawn(peer)
        await peer.keyboard.press('Shift+ArrowDown')
        await drawn(peer)
        await seenAs(t, peer, host, 'peer → host, items 2-3', { collapse: 'ArrowRight' })
        t.step('the host drags from the heading into item 1; the peer draws both parts')
        const heading = host.locator('.ezco-mde-body h1')
        const a = await wordBox(heading, 'note')
        const b = await wordBox(items(host).first().locator('p'), 'palette')
        await drag(host, a.left + 0.5, a.y, b.right - 0.5, b.y)
        await seenAs(t, host, peer, 'host → peer, heading to item 1')
        t.step('the peer selects all (Ctrl+A); the host draws the whole note as selected')
        // The range starts before the hidden front matter, where nothing is
        // drawn: checked by the text under the drawing, not by its ends.
        await peer.locator('.ezco-mde-body h1').click()
        await selectionRead(peer)
        await peer.keyboard.press('Control+a')
        await drawn(peer)
        await t.settled([host, peer])
        const all = await t.within(host, async () => {
            const s = (await liveOf(host))?.drawnSelections ?? []
            return s.length === 1 && s[0].text.includes('Sharing a note, live') && s[0].text.includes('tints each writer') && s[0]
        }, 6000, 'the host draws the peer’s select-all over the heading and the list')
        t.log(`select-all drawn: ${JSON.stringify(all && { from: all.from, to: all.to, rects: all.rects.length })}`)
        await t.shots('select all')
        await peer.keyboard.press('ArrowRight')
        await drawn(peer)
        await t.settled([host, peer])
        await t.within(host, async () => ((await liveOf(host))?.drawnSelections ?? []).length === 0, 6000, 'gone when it collapses')
    },
})

scenarios.push({
    name: 'ps-1-in-fence',
    tags: ['live', 'presence', 'presence-selection'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        await liveOn(t, peer)
        const name = `sel-${fresh()}.ts`
        t.step('the host writes a fence, then a paragraph after it')
        await paragraphUnderList(t, host, '')
        await typeFence(t, host, name, 'const first = 1\nconst second = 2')
        await t.settled([host, peer])
        // The owner may be asked to confirm a file of its own (files-collab's
        // item 3, fixed there): confirmed, as a person would.
        const proposal = host.locator(`.ezco-mde-file-proposal[data-file="${name}"] .is-accept`)
        if (await proposal.count()) await proposal.click()
        await t.within(peer, async () => (await markdownOf(peer)).includes(name), 6000, 'the peer has the fence')
        t.step('the peer selects “first” by Shift+arrows in the code; the host draws it in the fence')
        const peerLine = peer.locator('.ezco-mde-body .cm-editor[data-fence] .cm-line').first()
        await peerLine.click({ position: { x: 4, y: 4 } })
        await t.within(peer, inCode, 3000, 'the peer’s caret in the code')
        await peer.keyboard.press('Home')
        for (let i = 0; i < 6; i++) await peer.keyboard.press('ArrowRight')
        for (let i = 0; i < 5; i++) await peer.keyboard.press('Shift+ArrowRight')
        await frames(peer)
        await seenAs(t, peer, host, 'peer → host, in the fence', { collapse: 'ArrowRight', expectText: 'first' })
        t.step('the host drags over “second” on line 2; the peer draws it in the fence')
        const hostLine = host.locator('.ezco-mde-body .cm-editor[data-fence] .cm-line').nth(1)
        const box = await wordBox(hostLine, 'second')
        await drag(host, box.left + 0.5, box.y, box.right - 0.5, box.y)
        await t.within(host, inCode, 3000, 'the host’s caret in the code')
        await seenAs(t, host, peer, 'host → peer, in the fence', { collapse: 'ArrowRight', expectText: 'second' })
    },
})

// A selection running through a fence: from a paragraph above it to one
// below, by a drag. The fence's whole code is drawn as selected by its code
// block (a caret-less peer: the caret is in the paragraph below).
scenarios.push({
    name: 'ps-1-through-fence',
    tags: ['live', 'presence', 'presence-selection'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        await liveOn(t, peer)
        const name = `thru-${fresh()}.ts`
        // Found by their start: a caret drawn in a paragraph puts its name
        // tag in the paragraph's text.
        const aboveId = `Above ${fresh()}`
        const belowId = `Below ${fresh()}`
        const above = `${aboveId} words.`
        const below = `${belowId} words.`
        t.step('the host writes a paragraph, a fence and a paragraph after it')
        await paragraphUnderList(t, host, above)
        await host.keyboard.press('Enter')
        await drawn(host)
        await typeFence(t, host, name, 'let a = 1\nlet b = 2')
        await host.keyboard.press('ArrowDown')
        await t.within(host, async () => !(await inCode(host)) && (await host.evaluate(() => window.editor.view.hasFocus())), 3000, 'the caret out of the fence, below it')
        await drawn(host)
        await typeKeys(host, below)
        await t.settled([host, peer])
        const proposal = host.locator(`.ezco-mde-file-proposal[data-file="${name}"] .is-accept`)
        if (await proposal.count()) await proposal.click()
        await t.within(peer, async () => (await markdownOf(peer)).includes(below), 6000, 'the peer has the paragraph after the fence')
        t.log(`markdown: ${JSON.stringify((await markdownOf(peer)).slice(-120))}`)
        for (const [mover, other, label, backwards] of [[peer, host, 'peer → host', false], [host, peer, 'host → peer, backwards', true]]) {
            t.step(`${label}: a drag from “words” above the fence to “words” below it`)
            const a = await wordBox(mover.locator('.ezco-mde-body > p', { hasText: aboveId }), 'words')
            const b = await wordBox(mover.locator('.ezco-mde-body > p', { hasText: belowId }), 'words')
            if (backwards) await drag(mover, b.right - 0.5, b.y, a.left + 0.5, a.y)
            else await drag(mover, a.left + 0.5, a.y, b.right - 0.5, b.y)
            await seenAs(t, mover, other, label, { collapse: backwards ? 'ArrowLeft' : 'ArrowRight' })
            const fenceSelected = await other.evaluate(() => [...document.querySelectorAll('.ezco-mde-body .cm-editor[data-fence] .cm-peer-selection')].map((e) => e.textContent).join(''))
            t.log(`${label}: fence selection after collapse: ${JSON.stringify(fenceSelected)}`)
        }
    },
})

// 2. Footnote in the selection menu.

/** The focused item of the open selection menu, its label (the glyph left
 *  out), or null. */
const focusedItem = (page) =>
    page.evaluate(() => {
        const el = document.activeElement
        if (!el?.closest('.ezco-mde-selection-menu')) return null
        const clone = el.cloneNode(true)
        clone.querySelector('.ezco-mde-context-menu-item-icon')?.remove()
        return clone.textContent.trim()
    })

/** With text selected in a paragraph: Tab to the menu's button, Enter,
 *  ↑ (from the first item, the last: Footnote), Enter. Keys only. */
async function footnoteByKeys(t, page) {
    await page.keyboard.press('Tab')
    await t.within(page, () => page.evaluate(() => !!document.activeElement?.classList.contains('ezco-mde-selection-menu-btn')), 3000, 'the menu’s button focused by Tab')
    await page.keyboard.press('Enter')
    await t.within(page, async () => (await focusedItem(page)) !== null, 3000, 'the menu open, an item focused')
    for (let i = 0; i < 12 && (await focusedItem(page)) !== 'Footnote'; i++) await page.keyboard.press('ArrowUp')
    t.eq(await focusedItem(page), 'Footnote', 'Footnote reached by the arrows')
    await t.shots('footnote in the menu')
    await page.keyboard.press('Enter')
    await t.within(page, () => page.evaluate(() => !document.querySelector('.ezco-mde-selection-menu')), 3000, 'the menu closed')
    await drawn(page)
}

scenarios.push({
    name: 'ps-2-footnote-from-selection',
    tags: ['live', 'footnote', 'presence-selection'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        await liveOn(t, peer)
        const id = fresh()
        const sentence = `The sky ${id} is blue (Smith 2020).`
        t.step('the peer writes a paragraph and selects “ (Smith 2020)” by Shift+ArrowLeft')
        await paragraphUnderList(t, peer, sentence)
        await peer.keyboard.press('ArrowLeft')
        for (let i = 0; i < ' (Smith 2020)'.length; i++) await peer.keyboard.press('Shift+ArrowLeft')
        await drawn(peer)
        t.eq((await selectedOf(peer)).text, ' (Smith 2020)', 'the selection')
        t.step('Footnote, from the selection menu, by keys alone')
        await footnoteByKeys(t, peer)
        t.step('the caret after the moved text, in the definition: typing goes on there')
        const caretIn = await peer.evaluate(() => {
            const { $head, empty } = window.editor.state.selection
            return { empty, def: $head.node(1)?.type.name, atEnd: $head.parentOffset === $head.parent.content.size, text: $head.parent.textContent }
        })
        t.eq(caretIn, { empty: true, def: 'footnoteDefinition', atEnd: true, text: '(Smith 2020)' }, 'the caret at the end of the footnote’s text')
        await typeKeys(peer, ', p. 4')
        await t.settled([host, peer])
        const want = [`The sky ${id} is blue[^1].`, '[^1]: (Smith 2020), p. 4']
        for (const [page, who] of [[peer, 'peer'], [host, 'host']]) {
            const md = await markdownOf(page)
            t.expect(md.includes(`${want[0]}\n`) && md.trimEnd().endsWith(want[1]), `${who}: the note holds the reference and the definition at its end (${JSON.stringify(md.slice(-120))})`)
            const drawnNote = await page.evaluate((key) => {
                const para = [...document.querySelectorAll('.ezco-mde-body > p')].find((p) => p.textContent.includes(key))
                const ref = para?.querySelector('sup.ezco-mde-footnote-ref')
                const def = [...document.querySelectorAll('.ezco-mde-body section.ezco-mde-footnote-def')].pop()
                // The note's own text: a peer's caret tag drawn in it left out.
                const body = def?.querySelector('.ezco-mde-footnote-body')?.cloneNode(true)
                body?.querySelectorAll('.ezco-mde-presence').forEach((c) => c.remove())
                return { ref: ref?.textContent ?? null, label: def?.querySelector('.ezco-mde-footnote-label')?.textContent ?? null, body: body?.textContent ?? null }
            }, id)
            t.eq(drawnNote, { ref: '1', label: '1', body: '(Smith 2020), p. 4' }, `${who}: drawn as footnote 1 and its note`)
        }
        await t.shots('footnote made')
    },
})

// ------------------------------------------------------------------------------
// Critic cases (m4 critic, 2026-11-04)
// ------------------------------------------------------------------------------

/** On `page`, a per-frame watch of a peer's drawing: from the first frame
 *  `tint` is drawn (a box), every frame after without one is a gap (a
 *  flash); and a count of `caret` and `tint` elements taken out of the DOM
 *  (re-created rather than updated in place). */
const watchDrawing = (page, tint, caret) =>
    page.evaluate(({ tint, caret }) => {
        const probe = { frames: 0, gaps: 0, started: false, caretRemoved: 0, tintRemoved: 0, on: true, gapAt: [], removed: [] }
        window.__criticProbe = probe
        const tick = () => {
            if (!probe.on) return
            const shown = [...document.querySelectorAll(`.ezco-mde-body ${tint}`)].some((el) => el.getClientRects().length > 0)
            if (shown) probe.started = true
            if (probe.started) {
                probe.frames++
                if (!shown) {
                    probe.gaps++
                    probe.gapAt.push({ frame: probe.frames, elements: document.querySelectorAll(`.ezco-mde-body ${tint}`).length, sel: window.editor.storage.testing?.state()?.live?.drawnSelections?.map((d) => [d.from, d.to, d.rects.length]) })
                }
            }
            requestAnimationFrame(tick)
        }
        requestAnimationFrame(tick)
        // Which presence calls drop the drawing: prune and receive, logged
        // with the frame they came in and the carets known after.
        probe.calls = []
        const presence = window.editor.storage.liveSession?.presence
        if (presence && !presence.__wrapped) {
            presence.__wrapped = true
            for (const name of ['prune', 'receive']) {
                const original = presence[name]
                presence[name] = function (...args) {
                    const before = presence.carets().length
                    const ports = (window.editor.storage.liveSession?.session?.peers() ?? []).length
                    const out = original.apply(this, args)
                    const after = presence.carets().length
                    const p = window.__criticProbe
                    if (p?.on && (before !== after || name === 'prune' && before)) p.calls.push(`${p.frames}:${name}:${args[0]?.t ?? ''}:${before}->${after}:ports ${ports}->${(window.editor.storage.liveSession?.session?.peers() ?? []).length}`)
                    return out
                }
            }
        }
        const has = (node, sel) => node.nodeType === 1 && (node.matches(sel) || !!node.querySelector(sel))
        probe.observer = new MutationObserver((records) => {
            for (const r of records) for (const n of r.removedNodes) {
                if (has(n, caret)) {
                    probe.caretRemoved++
                    probe.removed.push(`${n.nodeName}.${n.className}`.slice(0, 60))
                }
                if (has(n, tint)) probe.tintRemoved++
            }
        })
        probe.observer.observe(document.querySelector('.ezco-mde-body'), { childList: true, subtree: true })
    }, { tint, caret })

const stopWatch = (page) =>
    page.evaluate(() => {
        const p = window.__criticProbe
        p.on = false
        p.observer.disconnect()
        return { frames: p.frames, gaps: p.gaps, caretRemoved: p.caretRemoved, tintRemoved: p.tintRemoved, gapAt: p.gapAt, removed: p.removed, calls: p.calls.filter((c) => !/:1->1:/.test(c)).slice(0, 20) }
    })

/** The mover extends its selection by `steps` Shift+ArrowRight, the other
 *  drawing each step before the next. */
async function extendSeen(t, mover, other, steps, label) {
    for (let i = 0; i < steps; i++) {
        await mover.keyboard.press('Shift+ArrowRight')
        await drawn(mover)
        const mine = await selectedOf(mover)
        await t.within(other, async () => {
            const s = (await liveOf(other))?.drawnSelections ?? []
            return s.length === 1 && s[0].from === mine.from && s[0].to === mine.to
        }, 6000, `${label}: step ${i + 1} drawn by the other (${mine.from}-${mine.to})`)
    }
}

// The brief's "nothing flashes": while a peer's selection grows a key at a
// time, the tint must be on screen in every frame (not taken away and
// drawn again), in prose and in a fence. Found (critic): in about half the
// runs, a frame or two with neither the tint nor the caret: the host's
// connection to the peer closes and is replaced (`session.peers()` 0, then
// 1), `presence.prune` drops the caret with its old port, and the next
// presence message draws it again a frame later (the `calls` log). Also
// seen for a bare caret moving (the comparison step), so not the drawing's
// own: presence keyed by port, not by person.
scenarios.push({
    name: 'ps-critic-tint-steady',
    tags: ['live', 'presence', 'presence-selection'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        await liveOn(t, peer)
        const word = `steady${fresh()}`
        await paragraphUnderList(t, host, `The ${word} word and the rest of it.`)
        await t.settled([host, peer])
        await t.within(peer, async () => (await markdownOf(peer)).includes(word), 6000, 'the peer has the paragraph')
        t.step('prose: the peer grows a selection by Shift+ArrowRight, twelve keys')
        const para = peer.locator('.ezco-mde-body > p', { hasText: word })
        const box = await wordBox(para, word)
        await peer.mouse.click(box.left + 0.5, box.y)
        await selectionRead(peer)
        await peer.keyboard.press('Home')
        await drawn(peer)
        await watchDrawing(host, '.ezco-mde-presence-selection', '.ezco-mde-presence')
        await extendSeen(t, peer, host, 12, 'prose')
        const prose = await stopWatch(host)
        t.log(`prose: ${JSON.stringify(prose)}`)
        t.eq(prose.gaps, 0, `prose: frames without the tint after it was first drawn (of ${prose.frames})`)
        // The caret's own widget re-made on a move is not this stream's
        // (a bare caret moved by ArrowRight does the same): logged, for
        // comparison, not asserted.
        await peer.keyboard.press('Home')
        await drawn(peer)
        await watchDrawing(host, '.ezco-mde-presence', '.ezco-mde-presence')
        for (let i = 0; i < 12; i++) {
            await peer.keyboard.press('ArrowRight')
            await drawn(peer)
            const head = (await selectedOf(peer)).head
            await t.within(host, async () => ((await liveOf(host))?.drawnCarets ?? []).some((c) => c.pos === head), 6000, `a bare caret's step ${i + 1} drawn`)
        }
        t.log(`prose, a bare caret moving: ${JSON.stringify(await stopWatch(host))}`)

        t.step('fence: the host writes one, the peer grows a selection in its code')
        await host.keyboard.press('End')
        await paragraphUnderList(t, host, '')
        const name = `steady-${fresh()}.ts`
        await typeFence(t, host, name, 'const steadyValue = 12345')
        await t.settled([host, peer])
        const proposal = host.locator(`.ezco-mde-file-proposal[data-file="${name}"] .is-accept`)
        if (await proposal.count()) await proposal.click()
        await t.within(peer, async () => (await markdownOf(peer)).includes(name), 6000, 'the peer has the fence')
        const line = peer.locator('.ezco-mde-body .cm-editor[data-fence] .cm-line').first()
        await line.click({ position: { x: 4, y: 4 } })
        await t.within(peer, inCode, 3000, 'the peer’s caret in the code')
        await peer.keyboard.press('Home')
        await frames(peer)
        await watchDrawing(host, '.cm-peer-selection', '.cm-peer-caret')
        await extendSeen(t, peer, host, 12, 'fence')
        const fence = await stopWatch(host)
        t.log(`fence: ${JSON.stringify(fence)}`)
        t.eq(fence.gaps, 0, `fence: frames without the tint after it was first drawn (of ${fence.frames})`)
    },
})

// ==============================================================================
// Acceptance pass (m4, 2026-11-04): the items verbatim, and three neighbours
// each. Written by a reviewer who has not read the stream's code: what is
// asserted is what the maintainer would look for on the other screen.
// ==============================================================================

/** What `page` draws of others' selections: each `{ key, from, to, text }`,
 *  and the computed colour of the tint and of the person's caret, so the
 *  record can say whether the range is in the selector's colour. */
const othersDrawn = (page) =>
    page.evaluate(() => {
        const live = window.editor.storage.testing.state().live
        const tint = document.querySelector('.ezco-mde-body .ezco-mde-presence-selection, .ezco-mde-body .cm-peer-selection')
        const caret = document.querySelector('.ezco-mde-body .ezco-mde-presence, .ezco-mde-body .cm-peer-caret')
        const colourOf = (el) => {
            if (!el) return null
            const s = getComputedStyle(el)
            return { bg: s.backgroundColor, fg: s.color, border: s.borderLeftColor }
        }
        // Every colour the caret's drawing uses (its bar, its name tag).
        const caretColours = caret ? [...new Set([caret, ...caret.querySelectorAll('*')].flatMap((el) => {
            const s = getComputedStyle(el)
            return [s.backgroundColor, s.color, s.borderLeftColor, s.borderTopColor, s.outlineColor]
        }))] : []
        return {
            selections: (live?.drawnSelections ?? []).map(({ key, from, to, text, rects }) => ({ key, from, to, text, boxes: rects.length })),
            carets: (live?.drawnCarets ?? []).map(({ key, pos }) => ({ key, pos })),
            tint: colourOf(tint),
            caret: caretColours,
        }
    })

/** The rgb channels of a CSS colour, alpha left out ('' when none). */
const rgbOf = (c) => {
    const n = (c ?? '').match(/\d*\.?\d+/g)?.slice(0, 3).map(Number) ?? []
    // `color(srgb r g b / a)` is in 0-1; `rgb()` in 0-255.
    const scale = /^color\(srgb/.test(c ?? '') ? 255 : 1
    return n.map((x) => Math.round(x * scale)).join(',')
}

/**
 * `mover` has selected something: `other` must show exactly that range
 * (from, to, its text), drawn (boxes), the tint not transparent, the
 * mover's caret at the head; then `collapse` pressed on the mover and the
 * drawing gone on `other`. Shots of both sides at each.
 */
async function otherShows(t, mover, other, label, { expectText = null, collapse = 'ArrowRight' } = {}) {
    await t.settled([mover, other])
    const mine = await selectedOf(mover)
    t.log(`${label}: mover ${JSON.stringify(mine)}`)
    t.expect(!mine.empty, `${label}: the mover has a selection`)
    if (expectText !== null) t.eq(mine.text, expectText, `${label}: the mover selected the intended text`)
    const ok = await t.within(other, async () => {
        const d = await othersDrawn(other)
        return d.selections.length === 1 && d.selections[0].from === mine.from && d.selections[0].to === mine.to
    }, 6000, `${label}: the other side draws ${mine.from}-${mine.to}`)
    const d = await othersDrawn(other)
    t.log(`${label}: other draws ${JSON.stringify(d)}`)
    if (ok) {
        const [sel] = d.selections
        t.eq(sel.text, mine.text, `${label}: the drawn range covers the same text`)
        t.expect(sel.boxes > 0, `${label}: drawn in boxes`)
        t.expect(d.carets.some((c) => c.key === sel.key && c.pos === mine.head), `${label}: the caret at the head ${mine.head}: ${JSON.stringify(d.carets)}`)
        t.expect(d.tint && !/rgba\(0, 0, 0, 0\)|transparent/.test(d.tint.bg), `${label}: the tint is visible (${d.tint?.bg})`)
        // The person's colour: the tint's rgb is one of the caret's colours.
        // Within 2 of 255 per channel: two colour spaces' rounding.
        const near = (x, y) => { const a = x.split(','), b = y.split(','); return a.length === 3 && b.length === 3 && a.every((v, i) => Math.abs(+v - +b[i]) <= 2) }
        if (d.tint && d.caret.length) t.expect(d.caret.map(rgbOf).some((c) => near(c, rgbOf(d.tint.bg))), `${label}: the tint in the caret's colour (tint ${d.tint.bg}, caret ${JSON.stringify(d.caret)})`)
    }
    await t.shots(`${label} selected`)
    if (collapse) {
        await mover.keyboard.press(collapse)
        await drawn(mover)
        await t.settled([mover, other])
        t.expect((await selectedOf(mover)).empty, `${label}: collapsed on the mover`)
        await t.within(other, async () => (await othersDrawn(other)).selections.length === 0, 6000, `${label}: gone on the other side once collapsed`)
        await t.shots(`${label} collapsed`)
    }
}

/** Click into `locator` just left of `word`, then Home/End-free: the caret
 *  placed before the word. */
async function caretBefore(page, locator, word) {
    const box = await wordBox(locator, word)
    await clickAt(page, box.left + 0.5, box.y)
    // A click lands on the nearest character boundary: walked to the
    // word's start by its offset in the block's text.
    const off = await page.evaluate((w) => {
        const { $head } = window.editor.state.selection
        return $head.parent.textContent.indexOf(w) - $head.parentOffset
    }, word)
    for (let i = 0; i < Math.abs(off); i++) await page.keyboard.press(off > 0 ? 'ArrowRight' : 'ArrowLeft')
    await drawn(page)
}

// ------------------------------------------------------------------------------
// Item 1, verbatim: Shift+arrows and a drag, in a paragraph, a list item,
// across blocks, inside a fence and through one, both directions.
// ------------------------------------------------------------------------------

scenarios.push({
    name: 'accept-ps-1-paragraph',
    tags: ['live', 'presence', 'presence-selection', 'accept-ps'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        await liveOn(t, peer)
        const id = fresh()
        await paragraphUnderList(t, peer, `Maintainer ${id} checks the selection here.`)
        await t.settled([host, peer])
        await t.within(host, async () => (await markdownOf(host)).includes(id), 6000, 'the host has the paragraph')
        t.step('peer: Shift+ArrowRight over “checks”')
        const pp = peer.locator('.ezco-mde-body > p', { hasText: id })
        await caretBefore(peer, pp, 'checks')
        for (let i = 0; i < 'checks'.length; i++) await peer.keyboard.press('Shift+ArrowRight')
        await drawn(peer)
        await otherShows(t, peer, host, 'para peer-keys', { expectText: 'checks' })
        t.step('host: a drag over “the selection”')
        const hp = host.locator('.ezco-mde-body > p', { hasText: id })
        const a = await wordBox(hp, 'the selection')
        await drag(host, a.left + 0.5, a.y, a.right - 0.5, a.y)
        await otherShows(t, host, peer, 'para host-drag', { expectText: 'the selection' })
        t.step('host: Shift+ArrowLeft; peer: a drag (the other way round)')
        await caretBefore(host, hp, 'here')
        for (let i = 0; i < 'selection '.length; i++) await host.keyboard.press('Shift+ArrowLeft')
        await drawn(host)
        await otherShows(t, host, peer, 'para host-keys', { expectText: 'selection ', collapse: 'ArrowLeft' })
        const b = await wordBox(pp, 'Maintainer')
        await drag(peer, b.right - 0.5, b.y, b.left + 0.5, b.y)
        await otherShows(t, peer, host, 'para peer-drag', { expectText: 'Maintainer', collapse: 'ArrowLeft' })
    },
})

scenarios.push({
    name: 'accept-ps-1-list-item',
    tags: ['live', 'presence', 'presence-selection', 'accept-ps'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        await liveOn(t, peer)
        t.step('host: Shift+ArrowRight over “command palette” in item 1')
        await caretBefore(host, items(host).first().locator('p'), 'command palette')
        for (let i = 0; i < 'command palette'.length; i++) await host.keyboard.press('Shift+ArrowRight')
        await drawn(host)
        await otherShows(t, host, peer, 'item host-keys', { expectText: 'command palette' })
        t.step('peer: a drag over “Peer pane” in item 2')
        const p2 = items(peer).nth(1).locator('p')
        await p2.scrollIntoViewIfNeeded()
        const a = await wordBox(p2, 'Peer pane')
        await drag(peer, a.left + 0.5, a.y, a.right - 0.5, a.y)
        await otherShows(t, peer, host, 'item peer-drag', { expectText: 'Peer pane' })
        t.step('peer: Shift+ArrowLeft in item 3; host: a drag in item 3')
        await caretBefore(peer, items(peer).nth(2).locator('p'), 'tints')
        // Until “what ” is selected: Firefox takes a press at the italic's
        // edge (the caret crosses the mark boundary first). Counted.
        let presses = 0
        while (presses < 10 && (await selectedOf(peer)).text !== 'what ') {
            await peer.keyboard.press('Shift+ArrowLeft')
            await drawn(peer)
            presses++
        }
        t.log(`Shift+ArrowLeft presses for “what ”: ${presses} (5 characters)`)
        await otherShows(t, peer, host, 'item peer-keys', { expectText: 'what ', collapse: 'ArrowLeft' })
        const b = await wordBox(items(host).nth(2).locator('p'), 'both are live')
        await drag(host, b.right - 0.5, b.y, b.left + 0.5, b.y)
        await otherShows(t, host, peer, 'item host-drag', { expectText: 'both are live', collapse: 'ArrowLeft' })
    },
})

scenarios.push({
    name: 'accept-ps-1-across-blocks',
    tags: ['live', 'presence', 'presence-selection', 'accept-ps'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        await liveOn(t, peer)
        t.step('host: from “Share it” Shift+ArrowDown twice (items 1 into 2 or 3)')
        await caretBefore(host, items(host).first().locator('p'), 'in the command')
        await host.keyboard.press('Shift+ArrowDown')
        await drawn(host)
        await host.keyboard.press('Shift+ArrowDown')
        await drawn(host)
        await host.keyboard.press('Shift+ArrowDown')
        await drawn(host)
        await otherShows(t, host, peer, 'across host-keys')
        t.step('peer: a drag from item 3 up into the heading')
        const h = await wordBox(peer.locator('.ezco-mde-body h1'), 'live')
        const i3 = items(peer).nth(2).locator('p')
        const b = await wordBox(i3, 'Edit together')
        await drag(peer, b.right - 0.5, b.y, h.left + 0.5, h.y)
        await otherShows(t, peer, host, 'across peer-drag', { collapse: 'ArrowLeft' })
        t.step('peer: Shift+ArrowDown from the heading; host: a drag down from the heading')
        await caretBefore(peer, peer.locator('.ezco-mde-body h1'), 'note')
        for (let i = 0; i < 2; i++) await peer.keyboard.press('Shift+ArrowDown')
        await drawn(peer)
        await otherShows(t, peer, host, 'across peer-keys')
        const hh = await wordBox(host.locator('.ezco-mde-body h1'), 'Sharing')
        const hb = await wordBox(items(host).nth(1).locator('p'), 'Open the link')
        await drag(host, hh.left + 0.5, hh.y, hb.right - 0.5, hb.y)
        await otherShows(t, host, peer, 'across host-drag')
    },
})

scenarios.push({
    name: 'accept-ps-1-fence',
    tags: ['live', 'presence', 'presence-selection', 'accept-ps'],
    // Found (acceptance, 2026-11-04): in Chromium, Shift+ArrowUp from the
    // paragraph below a fence and Shift+ArrowDown from the one above stop
    // at the fence: the selection never runs through it by keys (Firefox
    // does). The drawing of what is selected is right.
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        await liveOn(t, peer)
        const id = fresh()
        const name = `acc-${id}.py`
        t.step('peer writes a paragraph, a fence of three lines and a paragraph after it')
        await paragraphUnderList(t, peer, `Before ${id} the code.`)
        await peer.keyboard.press('Enter')
        await drawn(peer)
        await typeFence(t, peer, name, 'alpha = 1\nbeta = alpha + 1\ngamma = beta * 2')
        await peer.keyboard.press('ArrowDown')
        await t.within(peer, async () => !(await inCode(peer)) && (await peer.evaluate(() => window.editor.view.hasFocus())), 3000, 'out of the fence, below it')
        await drawn(peer)
        await typeKeys(peer, `After ${id} the code.`)
        await t.settled([host, peer])
        for (const page of [host, peer]) {
            const proposal = page.locator(`.ezco-mde-file-proposal[data-file="${name}"] .is-accept`)
            if (await proposal.count()) await proposal.click()
        }
        await t.within(host, async () => (await markdownOf(host)).includes(`After ${id}`), 6000, 'the host has it all')
        const lines = (page) => page.locator('.ezco-mde-body .cm-editor[data-fence] .cm-line')
        t.step('host: Shift+ArrowRight over “beta” on line 2, then Shift+ArrowDown onto line 3')
        const l2 = await wordBox(lines(host).nth(1), 'beta')
        await clickAt(host, l2.left + 0.5, l2.y)
        await t.within(host, inCode, 3000, 'the host in the code')
        await host.keyboard.press('Home')
        for (let i = 0; i < 4; i++) await host.keyboard.press('Shift+ArrowRight')
        await frames(host)
        await otherShows(t, host, peer, 'fence host-keys', { expectText: 'beta', collapse: null })
        await host.keyboard.press('Shift+ArrowDown')
        await frames(host)
        await otherShows(t, host, peer, 'fence host-keys two lines', { collapse: 'ArrowRight' })
        t.step('peer: a drag over “gamma” on line 3')
        // From “beta” to the “2” after it (the host's caret, drawn inside
        // “gamma”, splits that word's text).
        const l3a = await wordBox(lines(peer).nth(2), 'beta')
        const l3b = await wordBox(lines(peer).nth(2), '2')
        await drag(peer, l3a.left + 0.5, l3a.y, l3b.right - 0.5, l3b.y)
        await otherShows(t, peer, host, 'fence peer-drag', { expectText: 'beta * 2', collapse: 'ArrowRight' })
        t.step('host: a drag through the fence, the paragraph above to the one below')
        const above = await wordBox(host.locator('.ezco-mde-body > p', { hasText: `Before ${id}` }), 'the code')
        const below = await wordBox(host.locator('.ezco-mde-body > p', { hasText: `After ${id}` }), 'the code')
        await drag(host, above.left + 0.5, above.y, below.right - 0.5, below.y)
        await otherShows(t, host, peer, 'through host-drag', { collapse: 'ArrowRight' })
        t.step('peer: Shift+ArrowUp from the paragraph below through the fence')
        await caretBefore(peer, peer.locator('.ezco-mde-body > p', { hasText: `After ${id}` }), 'the code')
        for (let i = 0; i < 5; i++) {
            await peer.keyboard.press('Shift+ArrowUp')
            await drawn(peer)
        }
        const s = await selectedOf(peer)
        t.log(`peer's keyed selection through the fence: ${JSON.stringify(s)}`)
        t.expect(s.text.includes('alpha') && s.text.includes(`After ${id}`.slice(0, 5)), `the peer's keys selected through the fence (${JSON.stringify(s.text)})`)
        await otherShows(t, peer, host, 'through peer-keys', { collapse: 'ArrowLeft' })
        t.step('host: Shift+ArrowDown from the paragraph above through the fence')
        await caretBefore(host, host.locator('.ezco-mde-body > p', { hasText: `Before ${id}` }), 'the code')
        for (let i = 0; i < 5; i++) {
            await host.keyboard.press('Shift+ArrowDown')
            await drawn(host)
        }
        const s2 = await selectedOf(host)
        t.log(`host's keyed selection down through the fence: ${JSON.stringify(s2)}`)
        t.expect(s2.text.includes('gamma') && s2.text.includes('After'), `the host's keys selected through the fence (${JSON.stringify(s2.text)})`)
        await otherShows(t, host, peer, 'through host-keys', { collapse: 'ArrowRight' })
    },
})

// ------------------------------------------------------------------------------
// Item 1, neighbours (three): selecting by double- and triple-click and by
// words; a range held while the other side types before it; three people.
// ------------------------------------------------------------------------------

scenarios.push({
    name: 'accept-ps-1n-click-selections',
    tags: ['live', 'presence', 'presence-selection', 'accept-ps'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        await liveOn(t, peer)
        t.step('peer double-clicks “caret”')
        const p3 = items(peer).nth(2).locator('p')
        const w = await wordBox(p3, 'caret')
        await peer.mouse.dblclick(w.left + 2, w.y)
        await drawn(peer)
        await otherShows(t, peer, host, 'dblclick peer', { expectText: 'caret' })
        t.step('host triple-clicks item 2')
        const h2 = items(host).nth(1).locator('p')
        const v = await wordBox(h2, 'Peer pane')
        await host.mouse.click(v.left + 2, v.y, { clickCount: 3 })
        await drawn(host)
        await otherShows(t, host, peer, 'tripleclick host')
        t.step('peer: Ctrl+Shift+ArrowRight, three words')
        await caretBefore(peer, items(peer).first().locator('p'), 'in the')
        for (let i = 0; i < 3; i++) await peer.keyboard.press('Control+Shift+ArrowRight')
        await drawn(peer)
        await otherShows(t, peer, host, 'words peer')
    },
})

scenarios.push({
    name: 'accept-ps-1n-held-while-other-types',
    tags: ['live', 'presence', 'presence-selection', 'accept-ps'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        await liveOn(t, peer)
        const id = fresh()
        await paragraphUnderList(t, host, `Hold ${id} this phrase steady.`)
        await t.settled([host, peer])
        await t.within(peer, async () => (await markdownOf(peer)).includes(id), 6000, 'the peer has it')
        t.step('host selects “this phrase”')
        const hp = host.locator('.ezco-mde-body > p', { hasText: id })
        const a = await wordBox(hp, 'this phrase')
        await drag(host, a.left + 0.5, a.y, a.right - 0.5, a.y)
        await t.settled([host, peer])
        await t.within(peer, async () => (await othersDrawn(peer)).selections[0]?.text === 'this phrase', 6000, 'the peer draws it')
        t.step('peer types at the start of the paragraph; the host keeps its selection')
        const pp = peer.locator('.ezco-mde-body > p', { hasText: id })
        await caretBefore(peer, pp, 'Hold')
        await typeKeys(peer, 'Inserted words. ')
        await t.settled([host, peer])
        const hs = await selectedOf(host)
        t.eq(hs.text, 'this phrase', 'the host still has “this phrase” selected')
        const d = await t.within(peer, async () => {
            const x = await othersDrawn(peer)
            return x.selections.length === 1 && x.selections[0].text === 'this phrase' && x
        }, 6000, 'the peer still draws the host’s range over “this phrase”')
        t.log(`after typing: ${JSON.stringify(d)}`)
        await t.shots('range held after typing before it')
        t.step('peer types inside the host’s range')
        await caretBefore(peer, pp, 'phrase')
        await typeKeys(peer, 'new ')
        await t.settled([host, peer])
        const hs2 = await selectedOf(host)
        t.log(`host's selection after the peer typed inside it: ${JSON.stringify(hs2)}`)
        await t.within(peer, async () => {
            const x = await othersDrawn(peer)
            return x.selections.length === 1 && x.selections[0].from === hs2.from && x.selections[0].to === hs2.to
        }, 6000, `the peer draws the host’s range as the host has it (${hs2.from}-${hs2.to})`)
        await t.shots('range after typing inside it')
    },
})

scenarios.push({
    name: 'accept-ps-1n-three-people',
    tags: ['live', 'presence', 'presence-selection', 'accept-ps'],
    // Found (acceptance, 2026-11-04): in about a third of the runs the
    // third person sees the other two in one colour (their carets, tags and
    // tints alike), so the colour does not say whose range it is.
    async run(t) {
        const { host, peer, link } = await sharedPair(t, 'edit')
        await liveOn(t, peer)
        const carol = await t.side('carol')
        await joinByToolbar(carol, link)
        await liveOn(t, carol)
        t.step('host selects in item 1, peer in item 3; carol sees both, each in its colour')
        const a = await wordBox(items(host).first().locator('p'), 'command palette')
        await drag(host, a.left + 0.5, a.y, a.right - 0.5, a.y)
        const b = await wordBox(items(peer).nth(2).locator('p'), 'Show who wrote what')
        await drag(peer, b.left + 0.5, b.y, b.right - 0.5, b.y)
        await t.settled([host, peer, carol])
        const got = await t.within(carol, async () => {
            const d = await othersDrawn(carol)
            const texts = d.selections.map((s) => s.text).sort()
            return texts.length === 2 && texts[0] === 'Show who wrote what' && texts[1] === 'command palette' && d
        }, 8000, 'carol draws both selections')
        t.log(`carol: ${JSON.stringify(got)}`)
        // Each caret's tag colour, by its name, beside the tints.
        const tags = await carol.evaluate(() => [...document.querySelectorAll('.ezco-mde-body .ezco-mde-presence')].map((c) => [c.textContent.trim(), [...c.querySelectorAll('*')].map((e) => getComputedStyle(e).backgroundColor).filter((b) => !/rgba\(0, 0, 0, 0\)|255, 255, 255/.test(b))]))
        t.log(`carol's carets: ${JSON.stringify(tags)}`)
        const tints = await carol.evaluate(() => [...new Set([...document.querySelectorAll('.ezco-mde-body .ezco-mde-presence-selection')].map((e) => getComputedStyle(e).backgroundColor))])
        t.log(`carol's tints: ${JSON.stringify(tints)}`)
        t.expect(tints.length >= 2, `two colours of tint on carol's page (${JSON.stringify(tints)})`)
        for (const [page, who, want] of [[host, 'host', 'Show who wrote what'], [peer, 'peer', 'command palette']]) {
            const d = await t.within(page, async () => {
                const x = await othersDrawn(page)
                return x.selections.length === 1 && x.selections[0].text === want && x
            }, 6000, `${who} draws the other's selection only (carol has none)`)
            t.log(`${who}: ${JSON.stringify(d)}`)
        }
        await t.shots('three people')
        t.step('the peer collapses: carol keeps the host’s only')
        await peer.keyboard.press('ArrowRight')
        await drawn(peer)
        await t.settled([host, peer, carol])
        await t.within(carol, async () => {
            const d = await othersDrawn(carol)
            return d.selections.length === 1 && d.selections[0].text === 'command palette'
        }, 6000, 'carol draws the host’s only')
        await t.shots('three people, one collapsed')
    },
})

// ------------------------------------------------------------------------------
// Item 2, verbatim: select text, the selection menu, Footnote; the Markdown
// written (the demo's "Live Markdown output") and a round-trip through the
// file (the note opened again from the vault).
// ------------------------------------------------------------------------------

/** The demo's "Live Markdown output", opened, its text. */
async function liveOutputOf(page) {
    const details = page.locator('details', { hasText: 'Live Markdown output' }).first()
    if (!(await details.evaluate((d) => d.open))) await details.locator('summary').click()
    return details.evaluate((d) => {
        const clone = d.cloneNode(true)
        clone.querySelector('summary')?.remove()
        return clone.textContent
    })
}

/** The selection menu opened by its button (a click), Footnote clicked. */
async function footnoteByMouse(t, page) {
    await t.within(page, () => page.evaluate(() => [...document.querySelectorAll('.ezco-mde-selection-menu-btn')].some((b) => b.style.opacity === '1')), 3000, 'the selection button shown')
    const btn = await page.evaluateHandle(() => [...document.querySelectorAll('.ezco-mde-selection-menu-btn')].find((b) => b.style.opacity === '1'))
    await btn.asElement().click()
    const item = page.locator('.ezco-mde-selection-menu .ezco-mde-context-menu-item', { hasText: 'Footnote' }).first()
    await t.within(page, async () => (await item.count()) > 0 && (await item.isVisible()), 3000, 'Footnote in the menu')
    await t.shots('menu with footnote')
    await item.click()
    await t.within(page, () => page.evaluate(() => !document.querySelector('.ezco-mde-selection-menu')), 3000, 'the menu closed')
    await drawn(page)
}

/** A new note `name` made by the title bar's "Create new file" (as
 *  accept-idb does), focused, `text` typed. */
async function newNote(t, page, name, text) {
    const field = page.locator('.mac-titlebar .cm-toolbar-input').first()
    await field.click()
    await page.keyboard.press('Control+KeyA')
    await typeKeys(page, name)
    await waitFor(page, () => page.evaluate(() => [...document.querySelectorAll('.cm-search-result-label')].some((r) => r.textContent.startsWith('Create new file'))), 5000, 'Create new file')
    await page.locator('.cm-search-result-label', { hasText: 'Create new file' }).first().click()
    await waitFor(page, () => page.evaluate(() => document.activeElement?.classList.contains('ezco-mde-body')), 10_000, 'the new note focused')
    await typeKeys(page, text)
    await idle(page)
}

/** `name` opened away and back from the vault: the Markdown re-read. */
async function reopened(page, name, away = 'test.md') {
    await idle(page)
    await openFile(page, away)
    await fileOpen(page, away)
    await openFile(page, name)
    await fileOpen(page, name)
    return markdownOf(page)
}

scenarios.push({
    name: 'accept-ps-2-footnote',
    tags: ['footnote', 'presence-selection', 'accept-ps'],
    async run(t) {
        const host = await t.host()
        const id = fresh()
        const name = `fn-${id}.md`
        t.step('a new note, a paragraph with a source in it')
        await newNote(t, host, name, `# Notes ${id}\nThe tide rises twice a day according to the almanac of 1890 and falls.`)
        t.step('a drag over “according to the almanac of 1890”; the selection menu; Footnote')
        const p = host.locator('.ezco-mde-body p', { hasText: 'The tide' })
        const a = await wordBox(p, 'according')
        const b = await wordBox(p, '1890')
        await drag(host, a.left + 0.5, a.y, b.right - 0.5, b.y)
        t.eq((await selectedOf(host)).text, 'according to the almanac of 1890', 'the selection')
        await footnoteByMouse(t, host)
        await idle(host)
        const md = await markdownOf(host)
        t.log(`markdown: ${JSON.stringify(md)}`)
        const out = await liveOutputOf(host)
        t.log(`live output: ${JSON.stringify(out)}`)
        t.expect(/The tide rises twice a day\[\^1\] and falls\./.test(md), 'the reference where the text was, on the word before')
        t.expect(/\n\[\^1\]: according to the almanac of 1890\s*$/.test(md), 'the definition at the end holds the text')
        t.expect(out.includes('[^1]: according to the almanac of 1890') && out.includes('day[^1] and falls'), 'the Live Markdown output shows the same')
        await t.shots('footnote made')
        t.step('the note re-read from the vault: the same Markdown, drawn as a footnote')
        const again = await reopened(host, name)
        t.eq(again.trimEnd(), md.trimEnd(), 'the Markdown round-trips through the file')
        const drawnNote = await host.evaluate(() => ({
            ref: document.querySelector('.ezco-mde-body sup.ezco-mde-footnote-ref')?.textContent ?? null,
            def: document.querySelector('.ezco-mde-body section.ezco-mde-footnote-def')?.textContent ?? null,
        }))
        t.log(`drawn after reopening: ${JSON.stringify(drawnNote)}`)
        t.eq(drawnNote.ref, '1', 'the reference drawn as 1')
        t.expect((drawnNote.def ?? '').includes('according to the almanac of 1890'), 'the definition drawn')
        await t.shots('footnote reopened')
    },
})

// ------------------------------------------------------------------------------
// Item 2, neighbours (three): a second footnote before the first; marked
// text in the selection; a footnote made in a list item, live, seen by the
// other side.
// ------------------------------------------------------------------------------

scenarios.push({
    name: 'accept-ps-2n-second-footnote-before',
    tags: ['footnote', 'presence-selection', 'accept-ps'],
    async run(t) {
        const host = await t.host()
        const id = fresh()
        const name = `fn2-${id}.md`
        await newNote(t, host, name, `First para ${id} has early source text here.\nSecond para has late source text here.`)
        t.step('the second paragraph’s “late source text” made a footnote first')
        const p2 = host.locator('.ezco-mde-body p', { hasText: 'Second para' })
        let a = await wordBox(p2, 'late source text')
        await drag(host, a.left + 0.5, a.y, a.right - 0.5, a.y)
        await footnoteByMouse(t, host)
        t.step('then the first paragraph’s “early source text”')
        const p1 = host.locator('.ezco-mde-body p', { hasText: 'First para' })
        a = await wordBox(p1, 'early source text')
        await drag(host, a.left + 0.5, a.y, a.right - 0.5, a.y)
        t.eq((await selectedOf(host)).text, 'early source text', 'the second selection')
        await footnoteByMouse(t, host)
        await idle(host)
        const md = await markdownOf(host)
        t.log(`markdown: ${JSON.stringify(md)}`)
        const labels = [...md.matchAll(/\[\^([^\]]+)\]:/g)].map((m) => m[1])
        t.eq(new Set(labels).size, 2, `two distinct definitions (${JSON.stringify(labels)})`)
        const drawnRefs = await host.evaluate(() => [...document.querySelectorAll('.ezco-mde-body sup.ezco-mde-footnote-ref')].map((s) => s.textContent))
        t.eq(drawnRefs, ['1', '2'], 'numbered by first use: the first paragraph’s is 1')
        const defs = await host.evaluate(() => [...document.querySelectorAll('.ezco-mde-body section.ezco-mde-footnote-def')].map((s) => s.textContent.replace(/\s+/g, ' ').trim()))
        t.log(`definitions drawn: ${JSON.stringify(defs)}`)
        t.expect(defs.some((d) => /^1\s*early source text/.test(d)) && defs.some((d) => /^2\s*late source text/.test(d)), `each definition numbered as its reference (${JSON.stringify(defs)})`)
        await t.shots('two footnotes')
        const again = await reopened(host, name)
        t.eq(again.trimEnd(), md.trimEnd(), 'round-trips through the file')
    },
})

scenarios.push({
    name: 'accept-ps-2n-marks-kept',
    tags: ['footnote', 'presence-selection', 'accept-ps'],
    async run(t) {
        const host = await t.host()
        const id = fresh()
        const name = `fn3-${id}.md`
        await newNote(t, host, name, `Marks ${id} see `)
        await host.keyboard.press('Control+KeyB')
        await typeKeys(host, 'Smith')
        await host.keyboard.press('Control+KeyB')
        await typeKeys(host, ' and ')
        await host.keyboard.press('Control+KeyI')
        await typeKeys(host, 'Jones')
        await host.keyboard.press('Control+KeyI')
        await typeKeys(host, ' for more. End.')
        await idle(host)
        t.log(`before: ${JSON.stringify(await markdownOf(host))}`)
        t.step('select “see Smith and Jones for more” (from a space before it)')
        // By keys (a drag in Firefox from the space stopped at the bold's
        // edge: the selection was “ see”): Shift+ArrowRight until it ends
        // with “more”, counted.
        const p = host.locator('.ezco-mde-body p', { hasText: 'Marks' })
        await caretBefore(host, p, 'see')
        await host.keyboard.press('ArrowLeft')
        await drawn(host)
        let presses = 0
        while (presses < 40 && !(await selectedOf(host)).text.endsWith('more')) {
            await host.keyboard.press('Shift+ArrowRight')
            await drawn(host)
            presses++
        }
        t.log(`selected: ${JSON.stringify(await selectedOf(host))} in ${presses} presses (29 characters)`)
        await footnoteByMouse(t, host)
        await idle(host)
        const md = await markdownOf(host)
        t.log(`markdown: ${JSON.stringify(md)}`)
        t.expect(/\[\^1\]: see \*\*Smith\*\* and [*_]Jones[*_] for more\s*$/.test(md), 'the definition keeps bold and italic')
        t.expect(new RegExp(`Marks ${id}\\[\\^1\\]\\. End\\.`).test(md), 'the reference took the text’s place (the space before went with it)')
        await t.shots('marks kept')
        const again = await reopened(host, name)
        t.eq(again.trimEnd(), md.trimEnd(), 'round-trips through the file')
    },
})

scenarios.push({
    name: 'accept-ps-2n-list-item-live',
    tags: ['live', 'footnote', 'presence-selection', 'accept-ps'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        await liveOn(t, peer)
        t.step('the peer selects “Firefox and Safari” in item 1, Footnote from the menu')
        const p1 = items(peer).first().locator('p')
        const a = await wordBox(p1, 'Firefox and Safari')
        await drag(peer, a.left + 0.5, a.y, a.right - 0.5, a.y)
        t.eq((await selectedOf(peer)).text, 'Firefox and Safari', 'the selection')
        await footnoteByMouse(t, peer)
        await t.settled([host, peer])
        for (const [page, who] of [[peer, 'peer'], [host, 'host']]) {
            const md = await markdownOf(page)
            t.log(`${who}: ${JSON.stringify(md)}`)
            t.expect(/in\[\^1\], unless/.test(md), `${who}: the reference in item 1`)
            t.expect(/\n\[\^1\]: Firefox and Safari\s*$/.test(md), `${who}: the definition at the end`)
            t.expect(/^1\. \*\*Share it\*\*/m.test(md) && /^3\. \*\*Edit together\*\*/m.test(md), `${who}: the list intact`)
            const ref = await page.evaluate(() => document.querySelector('.ezco-mde-body ol > li sup.ezco-mde-footnote-ref')?.textContent ?? null)
            t.eq(ref, '1', `${who}: the reference drawn in the item`)
        }
        const out = await liveOutputOf(host)
        t.expect(out.includes('[^1]: Firefox and Safari'), 'the host’s Live Markdown output has it')
        await t.shots('footnote in a list item, both sides')
    },
})
