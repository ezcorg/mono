// SPDX-License-Identifier: AGPL-3.0-only
// ==============================================================================
// Links, previews and embeds, as the maintainer met them (m3 `links`)
// ==============================================================================
//
// Item 3: a link preview when its target is edited in the link popover.
// Item 4: removing a player a URL on its own line was turned into.
// Item 6: the caret and an embed (the arrows land on it, Delete removes it).
//
// One side each: none of these is live. The host's page (`?ws`, the demo's
// vault) is the reader's; the files are opened by the title bar's search as
// a person opens them.

import { caretsOf, clickAt, drawn, fileOpen, frames, idle, markdownOf, openFile, pasteText, settled, sharedPair, stateOf, textOf, typeAt, waitFor, warmPreview } from './lib.mjs'

// ------------------------------------------------------------------------------
// Reading what the reader sees
// ------------------------------------------------------------------------------

/** The note's own-line preview cards: which URL each is of. */
const cardsOf = (page) => page.evaluate(() => [...document.querySelectorAll('.ezco-mde-body .ezco-mde-own-line-card.ezco-mde-link-card')].map((c) => c.dataset.linkPreview))

/** The link popover as shown: its input's value, whether a card stands
 *  under it, the controls offered (by their labels). */
const popoverOf = (page) =>
    page.evaluate(() => {
        const form = [...document.querySelectorAll('.ezco-mde-link-popover')].find((f) => f.getBoundingClientRect().height > 0)
        if (!form) return null
        const input = form.querySelector('.ezco-mde-link-popover-input')
        const preview = form.querySelector('.ezco-mde-link-popover-preview')
        return {
            value: input?.value ?? null,
            card: !!preview && !preview.hidden && !!preview.querySelector('.ezco-mde-link-card'),
            controls: [...form.querySelectorAll('button')].filter((b) => !b.hidden && b.getBoundingClientRect().width > 0).map((b) => b.getAttribute('aria-label') || b.textContent?.trim() || ''),
        }
    })

/** The player cards in the note (own-line and `![](…)`), loaded or not. */
const playersOf = (page) =>
    page.evaluate(() =>
        [...document.querySelectorAll('.ezco-mde-body .ezco-mde-player')].map((p) => ({
            provider: p.dataset.provider,
            loaded: p.classList.contains('is-loaded'),
            controls: [...p.querySelectorAll('button')].map((b) => b.getAttribute('aria-label') || b.textContent || ''),
        })),
    )

/** What holds the focus and the note's selection: the kind of selection,
 *  the node selected (when a node is), the caret's block's text. */
const caretOf = (page) =>
    page.evaluate(() => {
        const { selection } = window.editor.state
        const active = document.activeElement
        return {
            kind: selection.constructor.name,
            node: selection.node?.type.name ?? null,
            from: selection.from,
            block: selection.$from.parent.textContent.slice(0, 60),
            focus: active === window.editor.view.dom ? 'note' : `${active?.tagName ?? ''}.${String(active?.className ?? '').split(' ')[0]}`,
        }
    })

/** The paragraph a URL stands alone in, as a locator. */
const ownLine = (page, href) => page.locator('.ezco-mde-body p').filter({ has: page.locator(`a[href="${href}"]`) }).first()

/** Scroll `locator` into view and wait until it stands still (the note's
 *  scroller may scroll smoothly: a point read mid-scroll is a miss). */
async function settleScroll(page, locator) {
    await locator.scrollIntoViewIfNeeded()
    let last = null
    for (let i = 0; i < 20; i++) {
        const box = await locator.boundingBox()
        if (last && box && Math.abs(box.y - last.y) < 0.5) return
        last = box
        // Asked again a frame later: still across two frames is still.
        await frames(page)
    }
}

/** Click into the middle of the link's text, as a person puts the caret in it. */
async function clickIntoLink(page, href) {
    const a = ownLine(page, href).locator(`a[href="${href}"]`).first()
    await settleScroll(page, a)
    const box = await a.boundingBox()
    await clickAt(page, box.x + box.width / 2, box.y + box.height / 2)
}

/** Click at the end of `locator`'s text (its last character's right edge). */
async function clickEnd(page, locator) {
    await settleScroll(page, locator)
    const { x, y } = await locator.evaluate((el) => {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
        let last = null
        for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.textContent.trim() && !node.parentElement.closest('[contenteditable="false"]')) last = node
        const range = document.createRange()
        range.setStart(last, Math.max(0, last.length - 1))
        range.setEnd(last, last.length)
        const rects = range.getClientRects()
        const r = rects[rects.length - 1]
        return { x: r.right - 1, y: r.top + r.height / 2 }
    })
    // The layout after the scroll drawn (a click at once landed in the
    // note's first heading in Chromium now and then).
    await frames(page)
    const inside = () => locator.evaluate((el) => { const { node } = window.editor.view.domAtPos(window.editor.state.selection.from); return el.contains(node) })
    // Held as a hand holds it: a press released at once is lost in
    // Chromium now and then (lib.mjs's `typeAt`).
    await clickAt(page, x, y)
    await drawn(page)
    // Now and then in Chromium the first click on embeds.md leaves the
    // caret at the note's start (SESSION.md): a person clicks again, and so
    // does this, saying so in the log.
    if (!(await inside())) {
        console.log(`    (the click at the end of "${(await locator.textContent()).slice(-30)}" left the caret at ${await page.evaluate(() => window.editor.state.selection.from)}: clicked again)`)
        await clickAt(page, x, y)
        await drawn(page)
    }
}

/** Paste `text` into the note as a person does: the clipboard, Ctrl+V; an
 *  IME-style insertion when the engine gives the page no clipboard. Returns
 *  which. */
async function pasteIntoNote(page, text) {
    const before = (await page.evaluate(() => window.editor.getText())).length
    const written = await page.evaluate((t) => navigator.clipboard.writeText(t).then(() => true, () => false), text).catch(() => false)
    if (written) {
        await page.keyboard.press('Control+KeyV')
        const arrived = await waitFor(page, async () => (await page.evaluate(() => window.editor.getText())).length > before, 2000, 'the paste').catch(() => false)
        if (arrived) return 'paste'
    }
    await page.keyboard.insertText(text)
    return 'insertText'
}

/** Open `name` by the title bar's search, as a person does, and wait for
 *  its text (`marker`), the editor idle and its first layout drawn. */
async function openNote(page, name, marker) {
    await openFile(page, name)
    await waitFor(page, () => page.evaluate((m) => window.editor.getText().includes(m), marker), 10_000, `${name} to open`)
    await fileOpen(page, name)
    await frames(page)
}

/** Until the link popover's preview has caught up with its input (it
 *  follows the input after a rest: `data-preview-for`, link-popover.ts). */
const previewCaughtUp = (page) =>
    waitFor(page, () => page.evaluate(() => {
        const form = [...document.querySelectorAll('.ezco-mde-link-popover')].find((f) => f.getBoundingClientRect().height > 0)
        const input = form?.querySelector('.ezco-mde-link-popover-input')
        return !!form && form.dataset.previewFor === input.value.trim() && form.dataset.previewPending !== 'true'
    }), 5000, 'the popover’s preview to follow its input')

/** Press `key` `times` times, logging where the caret is after each. */
async function pressLogged(t, page, key, times = 1, shotName = null) {
    const seen = []
    for (let i = 0; i < times; i++) {
        await page.keyboard.press(key)
        await drawn(page)
        const at = await caretOf(page)
        seen.push(at)
        t.log(`${key} ${i + 1}: ${JSON.stringify(at)}`)
        if (shotName) await t.shot(page, `${shotName}-${i + 1}`)
    }
    return seen
}

/** The line of the note's Markdown holding `needle`. */
const lineOf = async (page, needle) => (await markdownOf(page)).split('\n').find((l) => l.includes(needle)) ?? null

/** Whether the note's Markdown has a line that is exactly `line`. */
const hasLine = async (page, line) => (await markdownOf(page)).split('\n').includes(line)

const YOUTUBE = 'https://www.youtube.com/watch?v=aqz-KE-bpKQ'
const SOUNDCLOUD = 'https://soundcloud.com/mogotvibez/gangsta-1'

// ------------------------------------------------------------------------------
// The scenarios
// ------------------------------------------------------------------------------

export const scenarios = [
    {
        // Item 3, the maintainer's sequence: "Editing the target from
        // https://ogp.me/ to https://ogp.me counted as a new link, while
        // having an existing preview, and committing the change removed the
        // existing preview (with no ability to add it back while editing —
        // the pin does not show)."
        name: 'preview-target-edited',
        tags: ['links', 'item-3'],
        async run(t) {
            const host = await t.host()
            t.step('test.md, its own-line https://ogp.me/ and its card')
            await openNote(host, 'test.md', 'Link previews')
            await t.within(host, async () => (await cardsOf(host)).includes('https://ogp.me/'), 20_000, 'the card under https://ogp.me/')
            await ownLine(host, 'https://ogp.me/').scrollIntoViewIfNeeded()
            await t.shot(host, 'card')

            t.step('the caret into the link: the popover')
            await clickIntoLink(host, 'https://ogp.me/')
            await t.within(host, async () => (await popoverOf(host))?.value === 'https://ogp.me/', 3000, 'the popover with https://ogp.me/')
            t.log(`popover: ${JSON.stringify(await popoverOf(host))}`)
            await t.shot(host, 'popover')

            t.step('the target edited to https://ogp.me')
            await host.locator('.ezco-mde-link-popover-input').click()
            await host.keyboard.press('End')
            await host.keyboard.press('Backspace')
            // The popover's preview follows the input after a rest.
            await previewCaughtUp(host)
            const editing = await popoverOf(host)
            t.log(`popover while editing: ${JSON.stringify(editing)}`)
            t.eq(editing?.value, 'https://ogp.me', 'the input says https://ogp.me')
            // The same page: the note's card stands, no second one here.
            t.expect(!editing?.card, 'no second card in the popover for the same page (the note shows it)')
            t.eq(await cardsOf(host), ['https://ogp.me/'], 'the note’s card still there while editing')
            await t.shot(host, 'editing')

            t.step('Apply (Enter)')
            await host.keyboard.press('Enter')
            // Applied: the popover goes, and the card follows the link.
            await t.within(host, async () => !(await popoverOf(host)) && (await cardsOf(host)).includes('https://ogp.me'), 5000, 'the change applied')
            const md = await markdownOf(host)
            const line = md.split('\n').find((l) => l.includes('ogp.me') && !l.includes('Open Graph'))
            t.log(`the line: ${line}`)
            t.eq(line, 'https://ogp.me', 'the note says https://ogp.me, a bare URL still')
            t.eq(await cardsOf(host), ['https://ogp.me'], 'the card follows the link')
            await t.shot(host, 'applied')

        },
    },
    {
        // Item 3, the other half: "no ability to add it back while editing
        // — the pin does not show". The card hidden by its ×, the link's
        // popover, its target edited: the way back stays offered.
        name: 'preview-hidden-offered-back',
        tags: ['links', 'item-3'],
        async run(t) {
            const host = await t.host()
            t.step('test.md, its card')
            await openNote(host, 'test.md', 'Link previews')
            await t.within(host, async () => (await cardsOf(host)).includes('https://ogp.me/'), 20_000, 'the card under https://ogp.me/')
            await ownLine(host, 'https://ogp.me/').scrollIntoViewIfNeeded()
            t.step('the card hidden by its ×')
            await host.locator('.ezco-mde-body .ezco-mde-link-card').first().hover()
            await host.locator('.ezco-mde-body .ezco-mde-link-card .ezco-mde-link-card-hide').first().click()
            await t.within(host, async () => (await cardsOf(host)).length === 0, 3000, 'the card hidden')
            t.log(`line: ${(await markdownOf(host)).split('\n').find((l) => l.includes('ogp.me') && !l.includes('Open Graph'))}`)
            await t.shot(host, 'hidden')

            t.step('the popover on the plain link')
            await clickIntoLink(host, 'https://ogp.me/')
            await t.within(host, async () => !!(await popoverOf(host)), 3000, 'the popover on the hidden link')
            await previewCaughtUp(host)
            t.log(`popover: ${JSON.stringify(await popoverOf(host))}`)
            t.expect((await popoverOf(host))?.controls.some((c) => /show/i.test(c)), 'a "Show in note" control on the plain link')
            await t.shot(host, 'popover')

            t.step('its target edited: the control still there')
            await host.locator('.ezco-mde-link-popover-input').click()
            await host.keyboard.press('End')
            await host.keyboard.press('Backspace')
            await previewCaughtUp(host)
            const editing = await popoverOf(host)
            t.log(`popover while editing: ${JSON.stringify(editing)}`)
            t.expect(editing?.controls.some((c) => /show/i.test(c)), 'the "Show in note" control while the target is being edited')
            await t.shot(host, 'editing')

            t.step('"Show in note" pressed')
            const show = host.locator('.ezco-mde-link-popover button[aria-label="Show in note"]').first()
            if (await show.count()) {
                await show.click()
                await t.within(host, async () => (await cardsOf(host)).length === 1, 5000, 'the card back in the note')
                const after = (await markdownOf(host)).split('\n').find((l) => l.includes('ogp.me') && !l.includes('Open Graph'))
                t.eq(after, 'https://ogp.me', 'the edited target applied, the marker gone')
            }
            await t.shot(host, 'shown-again')
        },
    },
    {
        // Item 6: "Text selection/moving the cursor to a YouTube embed seemed
        // to fail (cursor always moved beyond the embed itself in either
        // direction, couldn't easily delete the embed)."
        name: 'caret-and-embed',
        tags: ['links', 'item-6'],
        async run(t) {
            const host = await t.host()
            t.step('embeds.md')
            await openNote(host, 'embeds.md', 'Players, loaded when pressed')
            await t.within(host, async () => (await playersOf(host)).length >= 6, 15_000, 'the players drawn')
            const above = host.locator('.ezco-mde-body p').filter({ hasText: 'Nothing is asked of the provider' }).first()

            t.step('↓ from the paragraph above the YouTube line')
            await clickEnd(host, above)
            t.log(`start: ${JSON.stringify(await caretOf(host))}`)
            const down = await pressLogged(t, host, 'ArrowDown', 2, 'down')
            t.expect(down[0].block === YOUTUBE, '↓ 1 on the URL’s line')
            t.expect(/player-card|own-line/.test(down[1].focus) || down[1].kind === 'NodeSelection', '↓ 2 on the player (selected)')

            t.step('Backspace with the player selected')
            await host.keyboard.press('Backspace')
            await drawn(host)
            t.log(`after Backspace: ${JSON.stringify(await caretOf(host))}, line: ${await lineOf(host, 'aqz-KE-bpKQ')}`)
            t.expect(!(await hasLine(host, YOUTUBE)), 'the YouTube line removed with its player')
            await t.shot(host, 'backspace')
            // Back as it was, by the note's undo.
            await host.keyboard.press('Control+KeyZ')
            await waitFor(host, () => hasLine(host, YOUTUBE), 3000, 'the undo to bring the line back').catch((e) => t.log(e.message))
            t.log(`after undo: ${await lineOf(host, 'aqz-KE-bpKQ')}`)

            t.step('↑ from the Vimeo line below')
            const vimeo = ownLine(host, 'https://vimeo.com/76979871')
            const box = await vimeo.locator('a').first().boundingBox()
            await clickAt(host, box.x + 2, box.y + box.height / 2)
            await host.keyboard.press('Home')
            await drawn(host)
            t.log(`start: ${JSON.stringify(await caretOf(host))}`)
            const up = await pressLogged(t, host, 'ArrowUp', 3, 'up')
            t.expect(/player-card|own-line/.test(up[0].focus) || up[0].kind === 'NodeSelection', '↑ 1 on the YouTube player')

            t.step('Backspace at the start of the line under the player')
            await settleScroll(host, vimeo)
            const box2 = await vimeo.locator('a').first().boundingBox()
            await clickAt(host, box2.x + 2, box2.y + box2.height / 2)
            await host.keyboard.press('Home')
            await drawn(host)
            t.log(`before: ${JSON.stringify(await caretOf(host))}`)
            await host.keyboard.press('Backspace')
            await drawn(host)
            const after = await caretOf(host)
            t.log(`after: ${JSON.stringify(after)}, YouTube line: ${await lineOf(host, 'aqz-KE-bpKQ')}`)
            t.expect((await hasLine(host, YOUTUBE)) && (await hasLine(host, 'https://vimeo.com/76979871')), 'the two URL lines not joined')
            await t.shot(host, 'backspace-below')
            if (!(await hasLine(host, YOUTUBE))) {
                await host.keyboard.press('Control+KeyZ')
                await waitFor(host, () => hasLine(host, YOUTUBE), 3000, 'the undo to bring the line back').catch((e) => t.log(e.message))
            }
            await host.keyboard.press('Escape')

            t.step('→ from the end of the YouTube URL, ← back')
            await clickEnd(host, ownLine(host, YOUTUBE))
            await host.keyboard.press('End')
            await drawn(host)
            t.log(`start: ${JSON.stringify(await caretOf(host))}`)
            const right = await pressLogged(t, host, 'ArrowRight', 2, 'right')
            t.expect(/player-card|own-line/.test(right[0].focus) || right[0].kind === 'NodeSelection', '→ at the URL’s end lands on the player')
            const left = await pressLogged(t, host, 'ArrowLeft', 2, 'left')
            t.expect(/player-card|own-line/.test(left[0].focus) || left[0].kind === 'NodeSelection', '← from the line below lands on the player')

            t.step('the explicit form, ![…](youtube): ↓ onto it, Delete')
            const explicitAbove = host.locator('.ezco-mde-body p').filter({ hasText: 'The explicit form is the image syntax' }).first()
            await clickEnd(host, explicitAbove)
            const down2 = await pressLogged(t, host, 'ArrowDown', 1, 'explicit-down')
            t.expect(down2[0].node === 'image' || /player-card/.test(down2[0].focus), '↓ 1 selects the explicit embed')
            await host.keyboard.press('Delete')
            await drawn(host)
            t.log(`after Delete: ${JSON.stringify(await caretOf(host))}, line: ${await lineOf(host, 'Big Buck Bunny, the trailer')}`)
            t.expect((await lineOf(host, 'Big Buck Bunny, the trailer')) === null, 'Delete removed the explicit embed')
            await t.shot(host, 'explicit-delete')
        },
    },
    {
        // Item 4: "For a link which is automatically converted to an embed
        // (like https://soundcloud.com/mogotvibez/gangsta-1), there's
        // currently no way to remove the inserted player, like there is
        // for link previews (which there should be)."
        name: 'embed-removed',
        tags: ['links', 'item-4'],
        async run(t) {
            const host = await t.host()
            t.step('embeds.md, a new line at its end')
            await openNote(host, 'embeds.md', 'Players, loaded when pressed')
            await t.within(host, async () => (await playersOf(host)).length >= 6, 15_000, 'the players drawn')
            const last = host.locator('.ezco-mde-body p').filter({ hasText: 'stays a link' }).last()
            await clickEnd(host, last)
            t.log(`clicked: ${JSON.stringify(await caretOf(host))}`)
            await host.keyboard.press('Enter')
            t.step('the SoundCloud URL pasted on its own line')
            const how = await pasteIntoNote(host, SOUNDCLOUD)
            t.log(`the URL went in by ${how}`)
            await t.within(host, async () => (await playersOf(host)).some((p) => p.provider === 'SoundCloud' && p.controls.length >= 0) && !!(await lineOf(host, 'gangsta-1')), 5000, 'its player card')
            const card = host.locator('.ezco-mde-body .ezco-mde-player').last()
            await card.scrollIntoViewIfNeeded()
            await card.hover()
            await frames(host)
            const players = await playersOf(host)
            t.log(`players: ${JSON.stringify(players.slice(-1))}`)
            t.expect(players.at(-1)?.controls.some((c) => /remove|hide/i.test(c)), 'an × on the player’s card to remove it')
            await t.shot(host, 'card-hovered')

            t.step('the × pressed: the player goes, the link stays')
            await card.locator('.ezco-mde-player-remove').click()
            await t.within(host, async () => !(await playersOf(host)).some((p) => p.provider === 'SoundCloud' && false) && (await lineOf(host, 'gangsta-1')) === `[${SOUNDCLOUD}]{.nopreview}`, 3000, 'the line written [url]{.nopreview}')
            t.log(`line: ${await lineOf(host, 'gangsta-1')}`)
            t.expect(!(await host.locator(`.ezco-mde-body p:has(a[href="${SOUNDCLOUD}"]) .ezco-mde-player`).count()), 'no player under the URL')
            t.expect(await host.locator(`.ezco-mde-body a[href="${SOUNDCLOUD}"]`).count() === 1, 'the link still there')
            await t.shot(host, 'removed')

            t.step('another note and back: the player stays away')
            // (Autosave writes the note: idle, it is written. A reload is
            // not used: the runner's init script clears the demo's seed
            // stamp on every load, so the seeds would be written over the
            // note.)
            await idle(host)
            await openNote(host, 'test.md', 'Link previews')
            await openNote(host, 'embeds.md', 'Players, loaded when pressed')
            t.eq(await lineOf(host, 'gangsta-1'), `[${SOUNDCLOUD}]{.nopreview}`, 'the marker read back from the file')
            t.expect(!(await host.locator(`.ezco-mde-body p:has(a[href="${SOUNDCLOUD}"]) .ezco-mde-player`).count()), 'no player after opening the note again')
            await ownLine(host, SOUNDCLOUD).scrollIntoViewIfNeeded()
            await t.shot(host, 'reopened')

            t.step('the popover on its link: "Show player"')
            await clickIntoLink(host, SOUNDCLOUD)
            await t.within(host, async () => !!(await popoverOf(host)), 3000, 'the popover')
            await t.within(host, async () => (await popoverOf(host))?.controls.includes('Show the SoundCloud player in the note again'), 3000, 'a "Show player" control')
            t.log(`popover: ${JSON.stringify(await popoverOf(host))}`)
            await t.shot(host, 'popover')
            const back = host.locator('.ezco-mde-link-popover-action').first()
            if (await back.count()) {
                await back.click()
                await t.within(host, async () => (await lineOf(host, 'gangsta-1')) === SOUNDCLOUD, 3000, 'the line a bare URL again')
                await t.within(host, async () => (await host.locator(`.ezco-mde-body p:has(a[href="${SOUNDCLOUD}"]) .ezco-mde-player`).count()) === 1, 3000, 'the player back')
                await t.shot(host, 'shown')
            }

            t.step('pressed: the player loads, no bar over it (mission 4: the bar went), its × at the corner')
            const playerCard = host.locator(`.ezco-mde-body p:has(a[href="${SOUNDCLOUD}"]) .ezco-mde-player-card`)
            await playerCard.click()
            await t.within(host, async () => (await host.locator(`.ezco-mde-body p:has(a[href="${SOUNDCLOUD}"]) .ezco-mde-player.is-loaded`).count()) === 1, 3000, 'the player loaded')
            const loaded = await host.locator(`.ezco-mde-body p:has(a[href="${SOUNDCLOUD}"]) .ezco-mde-player.is-loaded`).evaluate((p) => {
                const frame = p.querySelector('iframe').getBoundingClientRect()
                const x = p.querySelector('.ezco-mde-player-remove')?.getBoundingClientRect()
                return { bar: !!p.querySelector('.ezco-mde-player-bar'), x: !!x, xCentreOnEdge: !!x && Math.abs(x.top + x.height / 2 - frame.top) <= 2 }
            }).catch(() => null)
            t.log(`loaded: ${JSON.stringify(loaded)}`)
            t.expect(loaded && !loaded.bar && loaded.x && loaded.xCentreOnEdge, 'no bar; the × at the frame’s top edge')
            await frames(host)
            await t.shot(host, 'loaded')
            await host.locator(`.ezco-mde-body p:has(a[href="${SOUNDCLOUD}"]) .ezco-mde-player.is-loaded`).hover()
            await host.locator(`.ezco-mde-body p:has(a[href="${SOUNDCLOUD}"]) .ezco-mde-player-remove`).click()
            await t.within(host, async () => (await lineOf(host, 'gangsta-1')) === `[${SOUNDCLOUD}]{.nopreview}`, 3000, 'Remove on the loaded player marks the line plain too')
            await t.shot(host, 'removed-loaded')
            // Put back for the keyboard step, by the undo.
            await host.keyboard.press('Control+KeyZ')
            await t.within(host, async () => (await lineOf(host, 'gangsta-1')) === SOUNDCLOUD, 3000, 'the undo brings the player back')

            t.step('the keyboard: ↓ onto the card, Delete removes the embed')
            await clickIntoLink(host, SOUNDCLOUD)
            await host.keyboard.press('Escape')
            await pressLogged(t, host, 'ArrowDown', 1)
            const at = await caretOf(host)
            t.expect(/player-card/.test(at.focus), 'the card selected')
            await t.shot(host, 'card-selected')
            await host.keyboard.press('Delete')
            await t.within(host, async () => (await lineOf(host, 'gangsta-1')) === null, 3000, 'the URL line gone with its player')
            t.log(`after Delete: ${JSON.stringify(await caretOf(host))}`)
            await t.shot(host, 'deleted')
        },
    },
    // ------------------------------------------------------------------
    // Final acceptance pass (2026-10-31): the neighbours of items 3, 4, 6
    // ------------------------------------------------------------------
    {
        // Item 3: "a trailing slash, a fragment, a scheme-equivalent form
        // should not even count as a change for the preview's identity",
        // then a target that really changed (refetched), then the note's
        // undo. The card must follow at every step, never vanish.
        name: 'final-preview-equivalent-forms',
        tags: ['links', 'item-3', 'final'],
        async run(t) {
            const host = await t.host()
            t.step('test.md and its card under https://ogp.me/')
            await openNote(host, 'test.md', 'Link previews')
            await t.within(host, async () => (await cardsOf(host)).includes('https://ogp.me/'), 20_000, 'the card under https://ogp.me/')
            const previewsBefore = (await stateOf(host))?.previews
            t.log(`previews before: ${JSON.stringify(previewsBefore)}`)
            const ogpLine = async () => (await markdownOf(host)).split('\n').find((l) => /ogp\.me/i.test(l) && !l.includes('Open Graph')) ?? null
            /** In the link's popover: the input's text replaced by `target`
             *  (select all, typed), the preview caught up, Enter. */
            const retarget = async (href, target) => {
                await clickIntoLink(host, href)
                await t.within(host, async () => (await popoverOf(host))?.value === href, 3000, `the popover on ${href}`)
                await host.locator('.ezco-mde-link-popover-input').click()
                await host.keyboard.press('Control+KeyA')
                await host.keyboard.type(target)
                await previewCaughtUp(host)
                const editing = await popoverOf(host)
                t.log(`editing to ${target}: ${JSON.stringify(editing)}; cards ${JSON.stringify(await cardsOf(host))}`)
                t.expect((await cardsOf(host)).length === 1, `${target}: the note’s card still there while editing`)
                await t.shot(host, `editing-${target.replace(/\W+/g, '_')}`)
                await host.keyboard.press('Enter')
                await t.within(host, async () => !(await popoverOf(host)), 3000, `${target}: the popover closed`)
                await idle(host)
                return editing
            }
            for (const [from, to] of [['https://ogp.me/', 'https://ogp.me/#top'], ['https://ogp.me/#top', 'http://ogp.me/'], ['http://ogp.me/', 'HTTPS://OGP.ME']]) {
                t.step(`${from} → ${to}`)
                const editing = await retarget(from, to)
                t.expect(!editing?.card, `${to}: no second card offered in the popover for the same page`)
                t.expect(!editing?.controls.some((c) => /show/i.test(c)), `${to}: no "Show in note" offered while the card is shown`)
                await t.within(host, async () => (await cardsOf(host)).length === 1, 5000, `${to}: one card after applying`)
                t.log(`line: ${await ogpLine()} cards ${JSON.stringify(await cardsOf(host))} previews ${JSON.stringify((await stateOf(host))?.previews)}`)
                t.expect((await ogpLine())?.toLowerCase().includes(to.toLowerCase()), `${to}: the note says the new target`)
                await t.shot(host, `applied-${to.replace(/\W+/g, '_')}`)
            }

            t.step('the note’s undo, back to https://ogp.me/')
            await host.locator('.ezco-mde-body').first().click({ position: { x: 40, y: 10 } })
            for (let i = 0; i < 12 && (await ogpLine()) !== 'https://ogp.me/'; i++) {
                await host.keyboard.press('Control+KeyZ')
                await drawn(host)
            }
            t.eq(await ogpLine(), 'https://ogp.me/', 'undone to the first target')
            await t.within(host, async () => (await cardsOf(host)).length === 1, 5000, 'the card there after the undo')
            t.log(`after undo: cards ${JSON.stringify(await cardsOf(host))}`)
            await t.shot(host, 'undone')
        },
    },
    {
        // Item 4 on a live share: the host removes an auto-embed's player;
        // the peer's player goes too (the marker is in the shared Markdown);
        // the peer puts it back from the popover; the host's comes back.
        name: 'final-embed-removed-live',
        tags: ['links', 'item-4', 'live', 'final'],
        async run(t) {
            const host = await t.host()
            const url = `https://www.youtube.com/watch?v=final${Math.random().toString(36).slice(2, 7)}`
            t.step('the host pastes a YouTube URL on a line of its own in sharing.md')
            await typeAt(host, host.locator('.ezco-mde-body p').filter({ hasText: /\S/ }).last(), '')
            await host.keyboard.press('Enter')
            if (await host.evaluate(() => { const $h = window.editor.state.selection.$head; for (let d = $h.depth; d > 0; d--) if ($h.node(d).type.name === 'listItem') return true; return false })) await host.keyboard.press('Enter')
            await pasteIntoNote(host, url)
            await host.keyboard.press('Enter')
            const playerHere = (page) => page.locator(`.ezco-mde-body p:has(a[href="${url}"]) .ezco-mde-player`).count()
            await t.within(host, async () => (await playerHere(host)) === 1, 5000, 'the host’s player under the URL')
            const { peer } = await sharedPair(t, 'edit')
            await t.within(peer, async () => (await stateOf(peer))?.live?.ready, 10_000, 'the peer live')
            await t.within(peer, async () => (await playerHere(peer)) === 1, 8000, 'the peer’s player under the URL')
            await t.shots('both-players')

            t.step('the host presses the player’s ×')
            const card = host.locator(`.ezco-mde-body p:has(a[href="${url}"]) .ezco-mde-player`).first()
            await card.scrollIntoViewIfNeeded()
            await card.hover()
            await frames(host)
            await card.locator('.ezco-mde-player-remove').click()
            const marked = `[${url}]{.nopreview}`
            await t.within(host, async () => (await markdownOf(host)).split('\n').includes(marked), 3000, 'the host’s line marked {.nopreview}')
            await t.within(peer, async () => (await markdownOf(peer)).split('\n').includes(marked), 5000, 'the peer’s line marked {.nopreview}')
            await t.settled([host, peer])
            t.eq(await playerHere(host), 0, 'no player on the host')
            t.eq(await playerHere(peer), 0, 'no player on the peer')
            t.eq(await peer.locator(`.ezco-mde-body a[href="${url}"]`).count(), 1, 'the link still on the peer')
            await t.shots('removed')

            t.step('the peer puts it back from the popover')
            await clickIntoLink(peer, url)
            await t.within(peer, async () => (await popoverOf(peer))?.controls.some((c) => /player/i.test(c)), 3000, 'the peer’s popover offers the player back')
            t.log(`peer popover: ${JSON.stringify(await popoverOf(peer))}`)
            await t.shot(peer, 'popover')
            const back = peer.locator('.ezco-mde-link-popover-action').first()
            if (await back.count()) {
                await back.click()
                await t.within(peer, async () => (await playerHere(peer)) === 1, 3000, 'the peer’s player back')
                await t.within(host, async () => (await playerHere(host)) === 1, 5000, 'the host’s player back')
                t.expect(!(await markdownOf(host)).includes(marked), 'the marker gone on the host')
            }
            await t.shots('shown-again')
        },
    },
    // Item 6's neighbour: the player selected by the arrows, cut with
    // Ctrl+X (or copied with Ctrl+C), pasted at the note's end with Ctrl+V:
    // it moves (or is doubled), whole, as a selected code block would.
    ...['cut', 'copy'].map((how) => ({
        name: `final-caret-embed-${how}-paste`,
        tags: ['links', 'item-6', 'final', 'final-fixes'],
        async run(t) {
            const host = await t.host()
            const ownLines = async () => (await markdownOf(host)).split('\n').filter((line) => line === YOUTUBE).length
            t.step('embeds.md, ↓ onto the YouTube player')
            await openNote(host, 'embeds.md', 'Players, loaded when pressed')
            await t.within(host, async () => (await playersOf(host)).length >= 6, 15_000, 'the players drawn')
            const above = host.locator('.ezco-mde-body p').filter({ hasText: 'Nothing is asked of the provider' }).first()
            await clickEnd(host, above)
            const down = await pressLogged(t, host, 'ArrowDown', 2, 'down')
            const onPlayer = /player-card|own-line/.test(down[1].focus) || down[1].kind === 'NodeSelection'
            t.expect(onPlayer, '↓ 2 on the player')
            await t.shot(host, 'selected')

            if (how === 'cut') {
                t.step('Ctrl+X')
                await host.keyboard.press('Control+KeyX')
                // (Firefox sends no cut event to the card: the block goes
                // once the async clipboard has it.)
                await t.within(host, async () => !(await hasLine(host, YOUTUBE)), 3000, 'the YouTube line cut out with its player')
                t.log(`after cut: ${JSON.stringify(await caretOf(host))}`)
                t.expect((await caretOf(host)).focus === 'note', 'the note holds the focus after the cut')
                await t.shot(host, 'cut')
            } else {
                t.step('Ctrl+C')
                await host.keyboard.press('Control+KeyC')
                await drawn(host)
                t.eq(await ownLines(), 1, 'the YouTube line stays after a copy')
                // The paste needs the note's caret: ↓ out of the card, as
                // a person leaves it.
                await host.keyboard.press('ArrowDown')
                await drawn(host)
            }

            t.step('Ctrl+End, Enter, Ctrl+V')
            await host.keyboard.press('Control+End')
            await drawn(host)
            await host.keyboard.press('Enter')
            await host.keyboard.press('Control+KeyV')
            const want = how === 'cut' ? 1 : 2
            await t.within(host, async () => (await ownLines()) === want, 3000, `the YouTube line pasted at the end, a line of its own (${want} in the note)`)
            await idle(host)
            const md = await markdownOf(host)
            t.log(`the note's end: ${JSON.stringify(md.slice(-200))}`)
            t.expect(md.trimEnd().endsWith(YOUTUBE), 'the pasted line ends the note')
            // Its own lines only: the note also holds the explicit
            // `![…](…)` form of the same URL.
            t.eq(await ownLines(), want, `the URL’s own line ${want === 1 ? 'once' : 'twice'} in the note`)
            await t.within(host, async () => (await host.locator(`.ezco-mde-body p:has(a[href="${YOUTUBE}"]) .ezco-mde-player`).count()) === want, 3000, 'its player drawn there')
            await t.shot(host, 'pasted')
        },
    })),
    // The final-fixes critic: what Ctrl+C / Ctrl+X on the card reached by
    // ↓ put on the clipboard as text (the block's Markdown: its URL line),
    // read back by a paste into the title bar's field as a person would;
    // a cut then taken back with Ctrl+Z.
    ...['copy', 'cut'].map((how) => ({
        name: `critic-caret-embed-${how}-clipboard-text`,
        tags: ['links', 'item-6', 'final', 'final-fixes', 'critic'],
        async run(t) {
            const host = await t.host()
            t.step('embeds.md, ↓ onto the YouTube player')
            await openNote(host, 'embeds.md', 'Players, loaded when pressed')
            await t.within(host, async () => (await playersOf(host)).length >= 6, 15_000, 'the players drawn')
            const above = host.locator('.ezco-mde-body p').filter({ hasText: 'Nothing is asked of the provider' }).first()
            await clickEnd(host, above)
            const down = await pressLogged(t, host, 'ArrowDown', 2)
            t.expect(/player-card|own-line/.test(down[1].focus), '↓ 2 on the player')
            // Something else on the clipboard first: what is read back is
            // what the key put there.
            await host.evaluate(() => navigator.clipboard.writeText('before').catch(() => {}))
            await host.keyboard.press(how === 'cut' ? 'Control+KeyX' : 'Control+KeyC')
            if (how === 'cut') await t.within(host, async () => !(await hasLine(host, YOUTUBE)), 3000, 'the line cut out')
            else await drawn(host)
            t.step('paste into the title bar’s field')
            const field = host.locator('.mac-titlebar .cm-toolbar-input').first()
            let pasted = ''
            // Firefox writes the clipboard a moment after the key: pasted
            // again until the field holds something other than before.
            for (let i = 0; i < 5 && (!pasted || pasted === 'before'); i++) {
                await field.click()
                await host.keyboard.press('Control+KeyA')
                await host.keyboard.press('Control+KeyV')
                pasted = await waitFor(host, async () => (await field.inputValue()) || null, 2000, 'the paste in the field').catch(() => '')
            }
            t.log(`the clipboard's text: ${JSON.stringify(pasted)}`)
            t.eq(pasted.trim(), YOUTUBE, 'the clipboard’s text is the block’s Markdown (its URL line)')
            if (how === 'cut') {
                t.step('back in the note, Ctrl+Z')
                await host.keyboard.press('Escape')
                await clickEnd(host, above)
                await host.keyboard.press('Control+KeyZ')
                await t.within(host, async () => hasLine(host, YOUTUBE), 3000, 'the cut taken back by Ctrl+Z')
            }
            await t.shot(host, 'pasted')
        },
    })),
]

// ------------------------------------------------------------------------------
// Final re-pass (2026-10-31, tip dae61cc5): trying to break the cut and
// copy of an arrow-reached card (the final-fixes item 3): undo and redo, a
// preview card, another note, a live share from either side.
// ------------------------------------------------------------------------------

/** The host's own line holding `url` (a YouTube URL) after sharing.md's
 *  list, its player drawn. */
async function hostPlayerLine(t, host, url) {
    await typeAt(host, host.locator('.ezco-mde-body p').filter({ hasText: /\S/ }).last(), '')
    await host.keyboard.press('Enter')
    if (await host.evaluate(() => { const $h = window.editor.state.selection.$head; for (let d = $h.depth; d > 0; d--) if ($h.node(d).type.name === 'listItem') return true; return false })) await host.keyboard.press('Enter')
    await pasteIntoNote(host, url)
    await host.keyboard.press('Enter')
    await t.within(host, async () => (await playersAt(host, url)) === 1, 5000, 'the host’s player under the URL')
    await idle(host)
}
const playersAt = (page, url) => page.locator(`.ezco-mde-body p:has(a[href="${url}"]) .ezco-mde-player`).count()
const linesOf = async (page, url) => (await markdownOf(page)).split("\n").filter((l) => l === url || l === `<${url}>`).length

/** From the end of `url`'s own line, ↓ onto its card; whether it is there. */
async function ontoCard(t, page, url) {
    await clickEnd(page, ownLine(page, url).locator(`a[href="${url}"]`).first())
    const [at] = await pressLogged(t, page, 'ArrowDown', 1)
    return /player-card|own-line|link-card/.test(at.focus) || at.kind === 'NodeSelection'
}

scenarios.push(
    {
        // Cut, Ctrl+Z, Ctrl+Shift+Z, Ctrl+Z: the line and its player go and
        // come back each time, once.
        name: 'final2-embed-cut-undo-redo',
        tags: ['links', 'item-6', 'final2'],
        async run(t) {
            const host = await t.host()
            await openNote(host, 'embeds.md', 'Players, loaded when pressed')
            await t.within(host, async () => (await playersOf(host)).length >= 6, 15_000, 'the players drawn')
            const above = host.locator('.ezco-mde-body p').filter({ hasText: 'Nothing is asked of the provider' }).first()
            await clickEnd(host, above)
            const down = await pressLogged(t, host, 'ArrowDown', 2)
            t.expect(/player-card|own-line/.test(down[1].focus) || down[1].kind === 'NodeSelection', '↓ 2 on the player')
            const before = await markdownOf(host)
            const steps = [['Control+KeyX', 0, 'cut'], ['Control+KeyZ', 1, 'undone'], ['Control+Shift+KeyZ', 0, 'redone'], ['Control+KeyZ', 1, 'undone again']]
            for (const [key, want, what] of steps) {
                t.step(`${key}: ${what}`)
                await host.keyboard.press(key)
                await t.within(host, async () => (await linesOf(host, YOUTUBE)) === want, 3000, `${what}: the YouTube line ${want ? 'back once' : 'gone'}`)
                await drawn(host)
                t.log(`${what}: caret ${JSON.stringify(await caretOf(host))}`)
            }
            await t.within(host, async () => (await playersAt(host, YOUTUBE)) === 1, 3000, 'its player drawn again')
            await idle(host)
            t.eq(await markdownOf(host), before, 'the note as it was')
            await t.shot(host, 'undone-again')
        },
    },
    {
        // A preview card reached by ↓ (test.md's https://ogp.me/), Ctrl+X,
        // pasted at the note's end: the line moves with its card.
        name: 'final2-card-cut-paste',
        tags: ['links', 'item-6', 'final2'],
        async run(t) {
            const host = await t.host()
            await warmPreview(host, 'https://ogp.me/')
            await openNote(host, 'test.md', 'ogp')
            await t.within(host, async () => (await cardsOf(host)).includes('https://ogp.me/'), 20_000, 'the card under https://ogp.me/')
            t.step('↓ from the URL’s line onto its card, Ctrl+X')
            t.expect(await ontoCard(t, host, 'https://ogp.me/'), '↓ on the card')
            await host.keyboard.press('Control+KeyX')
            await t.within(host, async () => !(await hasLine(host, 'https://ogp.me/')), 3000, 'the line cut out with its card')
            t.eq(await cardsOf(host), [], 'no card left')
            t.step('Ctrl+End, Enter, Ctrl+V')
            await host.keyboard.press('Control+End')
            await drawn(host)
            await host.keyboard.press('Enter')
            await host.keyboard.press('Control+KeyV')
            await t.within(host, async () => hasLine(host, 'https://ogp.me/'), 3000, 'the line pasted')
            await t.within(host, async () => (await cardsOf(host)).includes('https://ogp.me/'), 5000, 'its card drawn there')
            t.expect((await markdownOf(host)).trimEnd().endsWith('https://ogp.me/'), 'at the note’s end')
            await t.shot(host, 'pasted')
        },
    },
    {
        // Copied in embeds.md, pasted into test.md: a player there.
        name: 'final2-embed-copy-other-note',
        tags: ['links', 'item-6', 'final2'],
        async run(t) {
            const host = await t.host()
            await openNote(host, 'embeds.md', 'Players, loaded when pressed')
            await t.within(host, async () => (await playersOf(host)).length >= 6, 15_000, 'the players drawn')
            await clickEnd(host, host.locator('.ezco-mde-body p').filter({ hasText: 'Nothing is asked of the provider' }).first())
            await pressLogged(t, host, 'ArrowDown', 2)
            await host.keyboard.press('Control+KeyC')
            await drawn(host)
            t.step('test.md, Ctrl+End, Enter, Ctrl+V')
            await openNote(host, 'test.md', 'ogp')
            await clickEnd(host, host.locator('.ezco-mde-body h1').first())
            await host.keyboard.press('Control+End')
            await drawn(host)
            await host.keyboard.press('Enter')
            await host.keyboard.press('Control+KeyV')
            await t.within(host, async () => hasLine(host, YOUTUBE), 3000, 'the YouTube line pasted in test.md')
            await t.within(host, async () => (await playersAt(host, YOUTUBE)) === 1, 3000, 'its player drawn')
            await t.shot(host, 'pasted')
        },
    },
    ...['host', 'peer'].map((who) => ({
        // On a live share: one side cuts the player reached by ↓ and pastes
        // it after the heading; the other side sees the line and its player
        // go, then come back there, once.
        name: `final2-embed-cut-live-${who}`,
        tags: ['links', 'item-6', 'live', 'final2'],
        async run(t) {
            const host = await t.host()
            const url = `https://www.youtube.com/watch?v=cut${Math.random().toString(36).slice(2, 7)}`
            await hostPlayerLine(t, host, url)
            const { peer } = await sharedPair(t, 'edit')
            await t.within(peer, async () => (await stateOf(peer))?.live?.ready, 10_000, 'the peer live')
            await t.within(peer, async () => (await playersAt(peer, url)) === 1, 8000, 'the peer’s player')
            await idle(peer)
            const [actor, other] = who === 'host' ? [host, peer] : [peer, host]
            t.step(`the ${who} ↓ onto the player, Ctrl+X`)
            t.expect(await ontoCard(t, actor, url), '↓ on the player')
            await actor.keyboard.press('Control+KeyX')
            await t.within(actor, async () => (await linesOf(actor, url)) === 0, 3000, 'cut out here')
            await t.within(other, async () => (await linesOf(other, url)) === 0, 5000, 'gone on the other side')
            await t.settled([host, peer])
            t.eq(await playersAt(other, url), 0, 'no player on the other side')
            await t.shots('cut')
            t.step(`the ${who} pastes it after the heading`)
            await clickEnd(actor, actor.locator('.ezco-mde-body h1').first())
            await actor.keyboard.press('Enter')
            await actor.keyboard.press('Control+KeyV')
            await t.within(actor, async () => (await linesOf(actor, url)) === 1, 3000, 'pasted here, once')
            t.log(`after the paste: ${JSON.stringify((await markdownOf(actor)).split('\n').filter((l) => l.includes(url)))}`)
            await t.within(other, async () => (await linesOf(other, url)) === 1, 5000, 'there on the other side, once')
            await t.settled([host, peer])
            for (const [side, page] of [['host', host], ['peer', peer]]) {
                t.eq(await playersAt(page, url), 1, `the ${side}: one player`)
                const md = await markdownOf(page)
                const at = md.split('\n')
                const h = at.findIndex((l) => l.startsWith('# '))
                t.expect(at.slice(h + 1, h + 4).some((l) => l === url || l === `<${url}>`), `the ${side}: the line right after the heading`)
            }
            t.eq(await markdownOf(peer), await markdownOf(host), 'the same note on both sides')
            await t.shots('pasted')
        },
    })),
)
