// SPDX-License-Identifier: AGPL-3.0-only
// ==============================================================================
// Stream `comments-3` (mission 5): the comment marks, cards and panel after
// study 01
// ==============================================================================
//
// The stream's one matrix (docs/agent-2026-10-26/m5-comments-3.md). Each
// scenario was run before the change (the reproduction: its expectations
// failing) and after (green). Real input only; every wait is on a state.
//
// - `comments-3-1-range-hover`: a comment over "*Italic* and **Bold** text"
//   is drawn in pieces (one per mark); hovering any piece, or the tag,
//   lights every piece; no piece's box reaches over the glyphs of the
//   piece before it (the negative margin that clipped an `<em>`'s last
//   letter).
// - `comments-3-2-reply-field`: the thread's "Reply…" pressed keeps its
//   place, its avatar, its width and its height; Reply, an icon button,
//   stands inside it (mission 10, item 2); no
//   "Reply to @…" anywhere, no Cancel; Escape puts it back.
// - `comments-3-3-active-card-bare`: the panel's looked-at card has no
//   background of its own.
// - `comments-3-4-menus`: the comment's menu: Reply and React, then Edit,
//   Resolve and Delete as one group; no "Open as file"; a composer has no
//   menu button. Reply and React from the menu do what they say.
// - `comments-3-6-spotlight`: a thread open, the note recedes: its code
//   window, its links and the other thread (its words and, in the panel,
//   its card) with it.
// - `comments-3-7a-quote`: in the panel, a comment's first bubble quotes
//   its words: italic, one line until the thread is looked at, a long
//   quote folded behind "Show more" even then.
// - `comments-3-7b-replies-hidden`: in the panel, a thread's replies stand
//   behind their count until it is looked at.
// - `comments-3-7d-time`: short relative times ("now", a date past a
//   week), the full time in the title, quieter than the name.
// - `comments-3-7e-react-in-reactions`: React stands in the reactions'
//   row, shown on the message pointed at.
// - `comments-3-look-<width>`: the shots beside study 01's (rest, open,
//   the panel, a card looked at), light and (with `--dark`) dark.

import { waitFor, drawn, clickOn, idle, typeKeys, frames, openPalette, answered, titleBarOf, sharedPair } from './lib.mjs'
import { commentWithKey, tagOf, cardsOf, demoComment, stillLayout, selectWord } from './accept-comments.scenario.mjs'

// ------------------------------------------------------------------------------
// Reading
// ------------------------------------------------------------------------------

/** Until nothing under `selector` (every match) is in a transition: a
 *  hover's or a spotlight's has ended, so a computed style is the rest's.
 *  (Animations that never end, a caret's blink, are not waited for.) */
const still = (page, selector, { subtree = true, ms = 3000 } = {}) =>
    waitFor(page, () => page.evaluate(([sel, deep]) => [...document.querySelectorAll(sel)].every((el) => el.getAnimations({ subtree: deep }).every((a) => a.playState !== 'running' || a.effect?.getTiming().iterations === Infinity)), [selector, subtree]), ms, `${selector} to stand still`)

/** The commented pieces in the list item that reads "Italic and Bold":
 *  each one's text, background, box, and the right edge of its own text
 *  (a DOM range over its glyphs). */
const piecesOf = (page) =>
    page.evaluate(() => {
        const li = [...document.querySelectorAll('.ezco-mde-body li')].find((x) => x.textContent.includes('Italic and Bold'))
        if (!li) return null
        return [...li.querySelectorAll('.ezco-mde-comment')].map((piece) => {
            const r = piece.getBoundingClientRect()
            const range = document.createRange()
            range.selectNodeContents(piece)
            const rects = [...range.getClientRects()]
            const text = rects.at(-1)
            return { text: piece.textContent, bg: getComputedStyle(piece).backgroundColor, left: r.left, right: r.right, top: r.top, textLeft: rects[0]?.left ?? 0, textRight: text?.right ?? 0 }
        })
    })

/** The open card, its foot (the thread's reply field) and what is in it. */
const footOf = (page) =>
    page.evaluate(() => {
        const card = [...document.querySelectorAll('.ezco-mde-comment-card')].find((c) => !c.hidden && c.getBoundingClientRect().height > 0)
        const foot = card?.querySelector('.ezco-mde-comment-reply')
        if (!foot) return null
        // Boxes from the card's own top: the note may scroll to show what
        // grew under the field, which is not the field moving.
        const top = card.getBoundingClientRect().top
        const box = (el) => {
            if (!el) return null
            const r = el.getBoundingClientRect()
            return { left: r.left, top: r.top - top, width: r.width, height: r.height, bottom: r.bottom - top }
        }
        const field = foot.querySelector('.ezco-mde-comment-reply-field')
        // The composer's one button: an icon named Reply (mission 10, item 2).
        const submit = [...card.querySelectorAll('.ezco-mde-comment-reply button')].find((b) => b.getAttribute('aria-label') === 'Reply')
        return {
            avatar: box(foot.querySelector(':scope > .ezco-mde-comment-avatar')),
            field: box(field),
            submit: box(submit),
            submitText: submit?.textContent ?? null,
            cancel: [...card.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Cancel'),
            replyTo: document.querySelectorAll('.ezco-mde-comment-reply-to').length,
            placeholder: card.querySelector('.ezco-mde-comment-input [data-placeholder]')?.dataset.placeholder ?? field?.textContent ?? '',
            menuButtons: foot.querySelectorAll('.ezco-mde-comment-menu-button').length,
            focused: !!document.activeElement?.closest('.ezco-mde-comment-reply .ezco-mde-comment-input'),
        }
    })

/** The labels and separators of the comment menu open now, in order. */
const menuOf = (page) =>
    page.evaluate(() => {
        const menu = document.querySelector('.ezco-mde-comment-menu')
        if (!menu) return null
        return [...menu.querySelectorAll('[role^="menuitem"], [role="separator"]')].map((x) => (x.getAttribute('role') === 'separator' ? '|' : x.textContent.trim()))
    })

/** The message `id`'s own control `selector` (in its bubble), a locator. */
const ownControl = (page, id, selector) =>
    page.locator(`.ezco-mde-comment-message[data-comment="${id.replace(/"/g, '\\"')}"]`).first().locator(`:scope > .ezco-mde-comment-bubble ${selector}`).first()

/** The demo's thread opened from its tag, standing still. */
async function openDemoThread(page) {
    const { id, tag } = await demoComment(page)
    await clickOn(page, tag)
    await waitFor(page, async () => (await cardsOf(page)).length === 1, 3000, 'the card')
    await stillLayout(page, id)
    return id
}

/** ⌘⇧M: the panel out, its cards drawn. */
async function showPanel(page) {
    await page.keyboard.press('Control+Shift+KeyM')
    await waitFor(page, () => page.evaluate(() => {
        const m = document.querySelector('.ezco-mde-comment-margin')
        return !!m && !m.hidden && !m.classList.contains('is-floating') && m.querySelectorAll('.ezco-mde-comment-card').length > 0
    }), 5000, 'the panel and its cards')
    await idle(page)
    await frames(page)
}

/** The panel's card for comment `id`, a locator. */
const panelCard = (page, id) => page.locator(`.ezco-mde-comment-margin:not(.is-floating) .ezco-mde-comment-card[data-comment="${id.replace(/"/g, '\\"')}"]`).first()

/** Where `word` starts (or ends) in `locator`'s text, on screen. */
const edgeOf = (locator, word, end) =>
    locator.evaluate((el, [w, e]) => {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
            const i = n.textContent.indexOf(w)
            if (i < 0) continue
            const r = document.createRange()
            const at = e ? i + w.length - 1 : i
            r.setStart(n, at)
            r.setEnd(n, at + 1)
            const box = r.getBoundingClientRect()
            return { x: e ? box.right - 1 : box.left + 1, y: box.top + box.height / 2 }
        }
        return null
    }, [word, end])

/** Drag a selection from the start of `from` in `a` to the end of `to` in
 *  `b` (`b` defaults to `a`). */
async function dragOver(page, a, from, to, b = a) {
    await a.scrollIntoViewIfNeeded()
    const start = await edgeOf(a, from, false)
    const end = await edgeOf(b, to, true)
    if (!start || !end) throw new Error(`no "${from}"…"${to}" to drag over`)
    await page.mouse.move(start.x, start.y)
    await page.mouse.down()
    await page.mouse.move(end.x, end.y, { steps: 8 })
    await page.mouse.up()
    await drawn(page)
}

/** A colour's distance from the note's background (0 the same, 1 far). */
const distance = (page, color) =>
    page.evaluate((c) => {
        const probe = (value) => {
            const ctx = document.createElement('canvas').getContext('2d')
            ctx.fillStyle = value
            ctx.fillRect(0, 0, 1, 1)
            return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3)
        }
        const bg = probe(getComputedStyle(document.querySelector('.ezco-mde-body')).getPropertyValue('--ezco-mde-bg').trim() || 'white')
        const fg = probe(c)
        return Math.hypot(...fg.map((v, i) => v - bg[i])) / Math.hypot(255, 255, 255)
    }, color)

// ------------------------------------------------------------------------------
// The scenarios
// ------------------------------------------------------------------------------

const scenarios = []

// --- Item 1: one hover and one box per range ----------------------------------

scenarios.push({
    name: 'comments-3-1-range-hover',
    tags: ['comments', 'accept'],
    async run(t) {
        const page = await t.side('reader', '')
        await waitFor(page, () => page.evaluate(() => window.editor.storage.comments.comments().length > 0), 15_000, 'the demo’s comments')
        t.step('a comment over "*Italic* and **Bold** text" (a drag, ⌘⌥M)')
        const li = page.locator('.ezco-mde-body li', { hasText: 'Italic and Bold' }).first()
        await dragOver(page, li, 'Italic', 'text')
        const said = `Marks ${Math.random().toString(36).slice(2, 7)}`
        await commentWithKey(page, said)
        // The drag's selection put down (it stays drawn over the words).
        await page.keyboard.press('ArrowRight')
        await drawn(page)
        await page.mouse.move(5, 5)
        await t.within(page, async () => ((await piecesOf(page)) ?? []).length > 0, 5000, 'the range drawn')
        await still(page, '.ezco-mde-body li .ezco-mde-comment')
        const rest = await piecesOf(page)
        t.log('pieces', JSON.stringify(rest))
        t.expect(rest && rest.length >= 3, `the range drawn in pieces, one per mark (${rest?.length})`)
        t.eq(rest.map((p) => p.text).join(''), 'Italic and Bold text', 'the pieces hold the commented words')
        t.step('no piece reaches over the glyphs before it (an <em>’s last letter whole)')
        for (let i = 1; i < rest.length; i++) {
            const [a, b] = [rest[i - 1], rest[i]]
            if (Math.abs(a.top - b.top) > 2) continue
            t.expect(b.left >= a.textRight - 0.5, `"${b.text}"’s box starts at ${b.left.toFixed(1)}, after "${a.text}"’s last glyph at ${a.textRight.toFixed(1)}`)
        }
        const last = rest.at(-1)
        t.expect(last.right >= last.textRight, `the last glyph inside the range’s box (${last.textRight.toFixed(1)} ≤ ${last.right.toFixed(1)})`)
        await t.shot(page, 'rest')
        t.step('hovering one piece lights every piece')
        const middle = await li.locator('.ezco-mde-comment', { hasText: 'and' }).first().boundingBox()
        await page.mouse.move(middle.x + middle.width / 2, middle.y + middle.height / 2)
        await t.within(page, async () => (await piecesOf(page)).some((p) => p.bg !== rest[0].bg), 3000, 'the hover’s tint')
        await still(page, '.ezco-mde-body li .ezco-mde-comment')
        const lit = await piecesOf(page)
        t.expect(lit.every((p) => p.bg === lit[1].bg && p.bg !== rest[1].bg), `every piece lit (${JSON.stringify(lit.map((p) => [p.text, p.bg]))})`)
        const hovered = await page.evaluate(() => window.editor.storage.testing.state().comments?.hovered ?? null)
        t.expect(Array.isArray(hovered) && hovered.length === 1, `the test surface says which comment is lit (${JSON.stringify(hovered)})`)
        await t.shot(page, 'hover')
        t.step('the pointer away: every piece at rest again')
        await page.mouse.move(5, 5)
        await t.within(page, async () => (await piecesOf(page)).every((p) => p.bg === rest[0].bg), 3000, 'every piece back at rest')
        t.step('hovering the tag lights the range too')
        const { tag } = await tagOf(page, said)
        const box = await tag.boundingBox()
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
        await t.within(page, async () => (await piecesOf(page)).every((p) => p.bg === lit[1].bg), 3000, 'every piece lit from the tag')
        await page.mouse.move(5, 5)
    },
})

// --- Items 2 and 7c: the reply field --------------------------------------------

scenarios.push({
    name: 'comments-3-2-reply-field',
    tags: ['comments', 'accept'],
    async run(t) {
        const page = await t.side('reader', '')
        const id = await openDemoThread(page)
        const before = await footOf(page)
        t.log('before', JSON.stringify(before))
        t.expect(before?.avatar && before?.field, `the foot: the reader’s avatar and the field (${JSON.stringify(before)})`)
        t.expect(!/@/.test(before.placeholder), `the field names nobody (${JSON.stringify(before.placeholder)})`)
        await t.shot(page, 'field')
        t.step('Reply… pressed: the same field, in place, with Reply (an icon) inside it')
        await clickOn(page, page.locator('.ezco-mde-comment-reply-field').first())
        await t.within(page, async () => (await footOf(page))?.focused, 3000, 'the field takes the caret')
        await frames(page)
        const after = await footOf(page)
        t.log('after', JSON.stringify(after))
        t.eq(after.replyTo, 0, 'no "Reply to @…" (ezco-mde-comment-reply-to)')
        t.expect(!/@/.test(after.placeholder), `the placeholder names nobody (${JSON.stringify(after.placeholder)})`)
        t.expect(after.avatar && Math.abs(after.avatar.left - before.avatar.left) < 1 && Math.abs(after.avatar.top - before.avatar.top) < 1, `the avatar stays where it was (${JSON.stringify([before.avatar, after.avatar])})`)
        t.expect(after.field && Math.abs(after.field.left - before.field.left) < 1 && Math.abs(after.field.width - before.field.width) < 1 && Math.abs(after.field.top - before.field.top) < 1, `the field keeps its place and width (${JSON.stringify([before.field, after.field])})`)
        // (Mission 10, item 2: the button stands inside the field, at its
        // bottom right, so the field written in is as tall as at rest.)
        t.expect(after.field && Math.abs(after.field.height - before.field.height) < 1, `the field keeps its height (${before.field?.height} → ${after.field?.height})`)
        t.expect(after.submit && after.field && after.submit.top >= after.field.top && after.submit.bottom <= after.field.bottom && after.submit.left >= after.field.left + after.field.width / 2 && after.submit.left + after.submit.width <= after.field.left + after.field.width, `Reply inside the field, at its right (${JSON.stringify([after.submit, after.field])})`)
        t.eq(after.submitText, '', 'Reply is an icon: no text')
        t.expect(!after.cancel, 'no Cancel (Escape puts it away)')
        t.eq(after.menuButtons, 0, 'no menu button by the field')
        await t.shot(page, 'composing')
        t.step('typed and posted with ⌘↵')
        const words = `Field ${Math.random().toString(36).slice(2, 7)}`
        await typeKeys(page, words)
        await page.keyboard.press('Control+Enter')
        await t.within(page, () => page.evaluate(([cid, w]) => window.editor.storage.comments.comments().find((c) => c.id === cid)?.replies.some((r) => r.body.includes(w)), [id, words]), 10_000, 'the reply written')
        await t.shot(page, 'posted')
        t.step('pressed again, then Escape: the field as it was')
        await clickOn(page, page.locator('.ezco-mde-comment-reply-field').first())
        await t.within(page, async () => (await footOf(page))?.focused, 3000, 'the field takes the caret')
        await page.keyboard.press('Escape')
        // The composer away, the card still open, the field as it was and
        // holding the focus (Escape again closes the card).
        const back = await t.within(page, async () => {
            const f = await footOf(page)
            return f && !f.focused && f.field && Math.abs(f.field.height - before.field.height) < 1 && !f.submit ? f : null
        }, 3000, 'Escape puts the composer away, the field back as it was')
        t.expect(back && Math.abs(back.field.left - before.field.left) < 1 && Math.abs(back.field.width - before.field.width) < 1, `the field in its place (${JSON.stringify(back?.field)})`)
        t.expect(await page.evaluate(() => !!document.activeElement?.matches('.ezco-mde-comment-reply-field')), 'the field holds the focus')
        await page.keyboard.press('Escape')
        await t.within(page, async () => (await cardsOf(page)).length === 0, 3000, 'Escape again closes the card')
    },
})

// --- Item 3: no background on the panel's looked-at card ------------------------

scenarios.push({
    name: 'comments-3-3-active-card-bare',
    tags: ['comments', 'accept'],
    async run(t) {
        const page = await t.side('reader', '')
        const { id } = await demoComment(page)
        await showPanel(page)
        t.step('the panel’s card pressed: looked at, on the page’s own surface')
        await clickOn(page, panelCard(page, id).locator('.ezco-mde-comment-author').first())
        await t.within(page, () => page.evaluate((cid) => window.editor.storage.comments.active() === cid, id), 3000, 'the card looked at')
        await still(page, '.ezco-mde-comment-margin')
        const bg = await panelCard(page, id).evaluate((c) => ({ active: c.classList.contains('is-active'), bg: getComputedStyle(c).backgroundColor }))
        t.expect(bg.active, 'the card is the active one')
        t.expect(/rgba\(0, 0, 0, 0\)|transparent/.test(bg.bg), `no background of its own (${bg.bg})`)
        await t.shot(page, 'active')
    },
})

// --- Items 4, 5 and 7f: the menus ------------------------------------------------

scenarios.push({
    name: 'comments-3-4-menus',
    tags: ['comments', 'accept'],
    async run(t) {
        const page = await t.side('reader', '')
        const id = await openDemoThread(page)
        t.step('the comment’s menu: Reply, React | Edit, Resolve, Delete | …; no Open as file')
        await clickOn(page, ownControl(page, id, '.ezco-mde-comment-menu-button'))
        const menu = await t.within(page, () => menuOf(page), 3000, 'the comment’s menu')
        t.log('menu', JSON.stringify(menu))
        const line = (menu ?? []).join(' ')
        t.expect(/^Reply React \| /.test(line), `Reply and React first (${line})`)
        t.expect(/(^|\| )Edit Resolve Delete( \||$)/.test(line), `Edit, Resolve and Delete one group (${line})`)
        t.expect(!menu?.includes('Open as file'), 'no Open as file')
        await t.shot(page, 'menu')
        t.step('React from the menu: the reactions')
        await clickOn(page, page.locator('.ezco-mde-comment-menu [role^="menuitem"]', { hasText: 'React' }).first())
        await t.within(page, () => page.evaluate(() => !!document.querySelector('.ezco-mde-reactions')), 3000, 'the reactions to give')
        await clickOn(page, page.locator('.ezco-mde-reactions .ezco-mde-emoji-cell[title="React 🎉"]').first())
        await t.within(page, () => page.evaluate((cid) => window.editor.storage.comments.comments().find((c) => c.id === cid)?.reactions.some((r) => r.emoji === '🎉'), id), 5000, 'the 🎉 given')
        t.step('Reply from the menu: the thread’s field takes the caret')
        await clickOn(page, ownControl(page, id, '.ezco-mde-comment-menu-button'))
        await t.within(page, () => menuOf(page), 3000, 'the menu again')
        await clickOn(page, page.locator('.ezco-mde-comment-menu [role^="menuitem"]', { hasText: 'Reply' }).first())
        await t.within(page, async () => (await footOf(page))?.focused, 3000, 'the reply composer focused at the thread’s foot')
        const foot = await footOf(page)
        t.eq(foot?.menuButtons, 0, 'the composer has no menu button')
        await page.keyboard.press('Escape')
        t.step('a reply’s menu (one’s own): no Open as file')
        const reply = await page.evaluate((cid) => window.editor.storage.comments.comments().find((c) => c.id === cid)?.replies[0]?.id, id)
        if (!(await cardsOf(page)).length) await openDemoThread(page)
        const replyButton = ownControl(page, reply, '.ezco-mde-comment-menu-button')
        if (await replyButton.count()) {
            await clickOn(page, replyButton)
            const items = await t.within(page, () => menuOf(page), 3000, 'the reply’s menu')
            t.expect(!items?.includes('Open as file'), `no Open as file on a reply (${JSON.stringify(items)})`)
            t.expect(items?.every((x) => ['Edit', 'Delete', '|'].includes(x)), `a reply’s menu holds what one does to one’s own (${JSON.stringify(items)})`)
            await page.keyboard.press('Escape')
        }
    },
})

// --- Item 6: the spotlight -------------------------------------------------------

scenarios.push({
    name: 'comments-3-6-spotlight',
    tags: ['comments', 'accept'],
    async run(t) {
        const page = await t.side('reader', '')
        await waitFor(page, () => page.evaluate(() => window.editor.storage.comments.comments().length > 0), 15_000, 'the demo’s comments')
        t.step('a second thread, on "editing"')
        // (A drag: the shared double click now and then selects nothing
        // under load, SESSION.md.)
        await dragOver(page, page.locator('.ezco-mde-body p', { hasText: 'Try editing' }).first(), 'editing', 'editing')
        const other = `Other ${Math.random().toString(36).slice(2, 7)}`
        await commentWithKey(page, other)
        const look = () => page.evaluate((w) => {
            const fence = document.querySelector('.ezco-mde-body .cm-editor[data-fence]')
            const link = [...document.querySelectorAll('.ezco-mde-body a')].find((a) => a.textContent === 'embeds')
            const c = window.editor.storage.comments.comments().find((x) => x.body.includes(w))
            const p = [...document.querySelectorAll('.ezco-mde-body p')].find((x) => x.textContent.includes('Try editing'))
            const mark = p?.querySelector('.ezco-mde-comment')
            const cs = (el) => (el ? getComputedStyle(el) : null)
            return { id: c?.id, fence: Number(cs(fence)?.opacity ?? 1) * Number(cs(fence?.parentElement)?.opacity ?? 1), link: cs(link)?.color, otherBg: cs(mark)?.backgroundColor, otherInk: cs(mark)?.color, text: cs(p)?.color }
        }, other)
        await page.mouse.move(5, 5)
        const rest = await look()
        t.log('rest', JSON.stringify(rest))
        t.step('the demo’s thread open: the note recedes')
        await openDemoThread(page)
        // (Each receding part on its own: a code window's caret blinks for ever.)
        await still(page, '.ezco-mde-body, .ezco-mde-body p, .ezco-mde-body a, .ezco-mde-body .ezco-mde-comment, .ezco-mde-body [contenteditable="false"], .ezco-mde-body .cm-editor', { subtree: false })
        const lit = await look()
        t.log('spotlit', JSON.stringify(lit))
        t.expect(lit.fence <= 0.6, `the code window recedes (opacity ${lit.fence})`)
        t.expect((await distance(page, lit.link)) < (await distance(page, rest.link)) * 0.7, `the link recedes (${rest.link} → ${lit.link})`)
        t.eq(lit.otherInk, lit.text, 'the other thread’s words in the receding ink')
        t.expect(lit.otherBg !== rest.otherBg, `the other thread’s tint fainter (${rest.otherBg} → ${lit.otherBg})`)
        await t.shot(page, 'spotlit')
        t.step('in the panel: the other thread’s card recedes while one is looked at')
        await page.keyboard.press('Escape')
        await showPanel(page)
        const { id } = await demoComment(page)
        await clickOn(page, panelCard(page, id).locator('.ezco-mde-comment-author').first())
        await t.within(page, () => page.evaluate((cid) => window.editor.storage.comments.active() === cid, id), 3000, 'the card looked at')
        await page.mouse.move(5, 5)
        await still(page, '.ezco-mde-comment-margin')
        const cards = await page.evaluate(([a, b]) => [a, b].map((cid) => {
            const card = document.querySelector(`.ezco-mde-comment-margin .ezco-mde-comment-card[data-comment="${CSS.escape(cid)}"]`)
            return card ? { inView: card.classList.contains('is-in-view'), opacity: Number(getComputedStyle(card).opacity) } : null
        }), [id, lit.id])
        t.log('cards', JSON.stringify(cards))
        t.expect(cards[0]?.opacity === 1, `the looked-at card at full strength (${JSON.stringify(cards[0])})`)
        t.expect(cards[1] && cards[1].opacity <= 0.6, `the other card recedes, in view or not (${JSON.stringify(cards[1])})`)
        await t.shot(page, 'panel-spotlit')
    },
})

// --- Item 7a: the quoted range ---------------------------------------------------

/** The quote in comment `id`'s panel card: its text, style, line count. */
const quoteOf = (page, id) =>
    page.evaluate((cid) => {
        const card = document.querySelector(`.ezco-mde-comment-margin .ezco-mde-comment-card[data-comment="${CSS.escape(cid)}"]`)
        const q = card?.querySelector('.ezco-mde-comment-bubble.is-anchor .ezco-mde-comment-quoted')
        if (!q) return null
        const text = q.querySelector('.ezco-mde-comment-quoted-text') ?? q
        const cs = getComputedStyle(text)
        const line = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.4
        const more = q.querySelector('.ezco-mde-comment-more')
        return { text: text.textContent, italic: cs.fontStyle, lines: Math.round(text.getBoundingClientRect().height / line), clipped: text.scrollWidth > text.clientWidth + 1 || text.scrollHeight > text.clientHeight + 1, more: more && !more.hidden ? more.textContent : null, beforeText: !!q.compareDocumentPosition(card.querySelector('.ezco-mde-comment-bubble.is-anchor .ezco-mde-comment-content')) }
    }, id)

scenarios.push({
    name: 'comments-3-7a-quote',
    tags: ['comments', 'accept'],
    async run(t) {
        const page = await t.side('reader', '')
        const { id } = await demoComment(page)
        t.step('a comment over two paragraphs and the heading between (a drag)')
        const first = page.locator('.ezco-mde-body p', { hasText: 'Video and audio from the vault' }).first()
        const last = page.locator('.ezco-mde-body p', { hasText: 'Select some text and choose' }).first()
        await dragOver(page, first, 'Video and audio', 'anywhere else.', last)
        const said = `Long ${Math.random().toString(36).slice(2, 7)}`
        await commentWithKey(page, said)
        const longId = await page.evaluate((w) => window.editor.storage.comments.comments().find((c) => c.body.includes(w))?.id, said)
        await showPanel(page)
        t.step('the demo’s card: its words quoted, italic, on one line')
        const q = await t.within(page, () => quoteOf(page, id), 3000, 'the quote in the first bubble')
        t.log('quote', JSON.stringify(q))
        t.eq(q?.text, 'travels with the file', 'the quoted words')
        t.eq(q?.italic, 'italic', 'italic')
        t.eq(q?.lines, 1, 'one line')
        t.step('the long one at rest: one line, cut')
        await panelCard(page, longId).scrollIntoViewIfNeeded()
        const rest = await t.within(page, () => quoteOf(page, longId), 3000, 'the long quote')
        t.log('long at rest', JSON.stringify(rest))
        t.eq(rest?.lines, 1, 'one line until looked at')
        t.expect(rest?.clipped, 'cut short')
        await t.shot(page, 'quote-rest')
        t.step('looked at: the quote wraps, folded after a few lines behind Show more')
        await clickOn(page, panelCard(page, longId).locator('.ezco-mde-comment-author').first())
        await t.within(page, () => page.evaluate((cid) => window.editor.storage.comments.active() === cid, longId), 3000, 'the card looked at')
        const open = await t.within(page, async () => {
            const x = await quoteOf(page, longId)
            return x && x.lines > 1 ? x : null
        }, 3000, 'the quote wrapping')
        t.log('long open', JSON.stringify(open))
        t.expect(open?.lines > 1 && open?.lines <= 4, `a few lines (${open?.lines})`)
        t.expect(open?.more === 'Show more', `"Show more" under it (${open?.more})`)
        await t.shot(page, 'quote-open')
        await clickOn(page, panelCard(page, longId).locator('.ezco-mde-comment-quoted .ezco-mde-comment-more').first())
        const full = await t.within(page, async () => {
            const x = await quoteOf(page, longId)
            return x && x.lines > open.lines ? x : null
        }, 3000, 'the whole quote')
        t.expect(full?.more === 'Show less' && !full?.clipped, `the whole quote, "Show less" under it (${JSON.stringify(full)})`)
        await t.shot(page, 'quote-full')
    },
})

// --- Item 7b: replies behind their count ----------------------------------------

scenarios.push({
    name: 'comments-3-7b-replies-hidden',
    tags: ['comments', 'accept'],
    async run(t) {
        const page = await t.side('reader', '')
        const { id } = await demoComment(page)
        await showPanel(page)
        const threadOf = () => page.evaluate((cid) => {
            const card = document.querySelector(`.ezco-mde-comment-margin .ezco-mde-comment-card[data-comment="${CSS.escape(cid)}"]`)
            if (!card) return null
            return { replies: card.querySelectorAll('.ezco-mde-comment-message.is-reply').length, summary: card.querySelector('.ezco-mde-comment-replies-summary')?.textContent ?? null, field: !!card.querySelector('.ezco-mde-comment-reply') }
        }, id)
        t.step('at rest: the comment alone, its replies counted')
        const rest = await threadOf()
        t.log('rest', JSON.stringify(rest))
        t.eq(rest?.replies, 0, 'no reply drawn')
        t.eq(rest?.summary, '1 reply', 'the count in their place')
        await t.shot(page, 'rest')
        t.step('the count pressed: the thread looked at, its replies and field shown')
        await clickOn(page, panelCard(page, id).locator('.ezco-mde-comment-replies-summary').first())
        await t.within(page, async () => (await threadOf())?.replies === 1, 3000, 'the reply drawn')
        const open = await threadOf()
        t.expect(open.summary === null && open.field, `no count, the field under the thread (${JSON.stringify(open)})`)
        await t.shot(page, 'open')
        t.step('another place looked at: the count again')
        await page.keyboard.press('Escape')
        await t.within(page, async () => (await threadOf())?.replies === 0, 3000, 'the replies behind their count again')
    },
})

// --- Item 7d: relative times -----------------------------------------------------

scenarios.push({
    name: 'comments-3-7d-time',
    tags: ['comments', 'accept'],
    async run(t) {
        const page = await t.side('reader', '')
        const id = await openDemoThread(page)
        const times = () => page.evaluate(() => [...document.querySelectorAll('.ezco-mde-comment-card .ezco-mde-comment-message:not(.is-composer)')].map((m) => {
            const time = m.querySelector(':scope > .ezco-mde-comment-bubble .ezco-mde-comment-time')
            const who = m.querySelector(':scope > .ezco-mde-comment-bubble .ezco-mde-comment-author')
            return { id: m.dataset.comment, text: time?.textContent, title: time?.title, color: time && getComputedStyle(time).color, size: time && parseFloat(getComputedStyle(time).fontSize), who: who && getComputedStyle(who).color, whoSize: who && parseFloat(getComputedStyle(who).fontSize) }
        }))
        const seeded = (await times()).find((x) => x.id === id)
        t.log('seeded', JSON.stringify(seeded))
        t.expect(/^[A-Z][a-z]{2} \d{1,2}$/.test(seeded?.text ?? ''), `past a week: the date, short (${seeded?.text})`)
        t.expect(/10[:.]05/.test(seeded?.title ?? ''), `the full time in the title (${seeded?.title})`)
        t.expect((await distance(page, seeded.color)) < (await distance(page, seeded.who)) * 0.75, `quieter than the name (${seeded.color} against ${seeded.who})`)
        t.step('a reply posted now says "now"')
        await clickOn(page, page.locator('.ezco-mde-comment-reply-field').first())
        await t.within(page, async () => (await footOf(page))?.focused, 3000, 'the field takes the caret')
        const words = `Now ${Math.random().toString(36).slice(2, 7)}`
        await typeKeys(page, words)
        await page.keyboard.press('Control+Enter')
        const fresh = await t.within(page, async () => {
            const all = await times()
            const ids = await page.evaluate(([cid, w]) => window.editor.storage.comments.comments().find((c) => c.id === cid)?.replies.filter((r) => r.body.includes(w)).map((r) => r.id), [id, words])
            return all.find((x) => ids?.includes(x.id)) ?? null
        }, 10_000, 'the reply drawn')
        t.eq(fresh?.text, 'now', 'the new reply’s time')
        await t.shot(page, 'times')
    },
})

// --- Item 7e: React in the reactions' row ---------------------------------------

scenarios.push({
    name: 'comments-3-7e-react-in-reactions',
    tags: ['comments', 'accept'],
    async run(t) {
        const page = await t.side('reader', '')
        const id = await openDemoThread(page)
        const reacts = () => page.evaluate(() => [...document.querySelectorAll('.ezco-mde-comment-card .ezco-mde-comment-message:not(.is-composer)')].map((m) => {
            const bubble = m.querySelector(':scope > .ezco-mde-comment-bubble')
            const inRow = bubble.querySelector('.ezco-mde-comment-reactions .is-react')
            return { id: m.dataset.comment, inRow: !!inRow, inByline: bubble.querySelectorAll('.ezco-mde-comment-head .is-react').length, opacity: inRow ? Number(getComputedStyle(inRow).opacity) : null }
        }))
        await page.mouse.move(5, 5)
        await still(page, '.ezco-mde-comment-card')
        const rest = await reacts()
        t.log('rest', JSON.stringify(rest))
        t.expect(rest.every((m) => m.inRow && m.inByline === 0), `React in each message’s reactions row, not its byline (${JSON.stringify(rest)})`)
        t.expect(rest.every((m) => m.opacity === 0), 'hidden while the message is not pointed at')
        t.step('the message pointed at: its React shows')
        const bubble = page.locator(`.ezco-mde-comment-message[data-comment="${id.replace(/"/g, '\\"')}"] > .ezco-mde-comment-bubble`).first()
        const box = await bubble.boundingBox()
        await page.mouse.move(box.x + box.width / 2, box.y + 8)
        await t.within(page, async () => (await reacts()).find((m) => m.id === id)?.opacity > 0, 3000, 'React shown')
        await still(page, '.ezco-mde-comment-card')
        const hover = await reacts()
        t.eq(hover.find((m) => m.id === id)?.opacity, 1, 'shown in full on the message pointed at')
        await t.shot(page, 'hover')
        t.step('React pressed: the reactions to give')
        await clickOn(page, ownControl(page, id, '.ezco-mde-comment-reactions .is-react'))
        await t.within(page, () => page.evaluate(() => !!document.querySelector('.ezco-mde-reactions')), 3000, 'the reactions to give')
        await page.keyboard.press('Escape')
    },
})

// --- The shots beside study 01 ---------------------------------------------------

for (const width of [1400, 1000]) {
    scenarios.push({
        name: `comments-3-look-${width}`,
        tags: ['comments', 'accept'],
        async run(t) {
            const page = await t.side('reader', '')
            if (width !== 1400) await page.setViewportSize({ width, height: 900 })
            const { id } = await demoComment(page)
            await page.mouse.move(5, 5)
            await t.shot(page, 'rest')
            await openDemoThread(page)
            await t.shot(page, 'open')
            await page.keyboard.press('Escape')
            await t.within(page, async () => (await cardsOf(page)).length === 0, 3000, 'the card closed')
            await showPanel(page)
            await page.mouse.move(5, 5)
            await still(page, '.ezco-mde-comment-margin')
            await t.shot(page, 'panel')
            await clickOn(page, panelCard(page, id).locator('.ezco-mde-comment-author').first())
            await t.within(page, () => page.evaluate((cid) => window.editor.storage.comments.active() === cid, id), 3000, 'the card looked at')
            await page.mouse.move(5, 5)
            await still(page, '.ezco-mde-comment-margin')
            await t.shot(page, 'panel-active')
            t.expect((await cardsOf(page)).length >= 1, 'the panel’s cards')
        },
    })
}

// ------------------------------------------------------------------------------
// Critic cases (m5 comments-3 critique)
// ------------------------------------------------------------------------------
//
// Each reproduces something the critic found broken on 789c60b3:
//
// - `comments-3-critic-overlap-seams`: two comments overlapping inside one
//   text node. ProseMirror splits a piece at the other range's ends and
//   every split part keeps the piece's `is-start`/`is-end`, so a part in
//   the middle reaches 3px over the glyph before it (item 1 again).
// - `comments-3-critic-keyboard-focus`: "Show more" on a quote, pressed
//   with Enter, re-renders the card and moves the quote's box: the focus
//   falls to the page's body.
// - `comments-3-critic-resolved-hover`: the hover sheet outranks
//   `.is-resolved:not(.is-active)`: a resolved range turns amber when
//   pointed at (before m5 it stayed grey).

scenarios.push({
    name: 'comments-3-critic-overlap-seams',
    tags: ['comments', 'accept'],
    async run(t) {
        const page = await t.side('reader', '')
        await waitFor(page, () => page.evaluate(() => window.editor.storage.comments.comments().length > 0), 15_000, 'the demo’s comments')
        const li = page.locator('.ezco-mde-body li', { hasText: 'Italic' }).filter({ hasText: 'Bold' }).first()
        t.step('comment A over "Italic an", comment B over "nd Bold text" (from the n): they overlap inside " and "')
        // (The selections set by position: a drag that starts on commented
        // text is taken by the comment. What is tested is the drawing.)
        const select = (from, to) => page.evaluate(([a, b]) => {
            let base = -1
            window.editor.state.doc.descendants((node, pos) => {
                if (base < 0 && node.isTextblock && node.textContent.startsWith('Italic and Bold')) base = pos + 1
                return base < 0
            })
            window.editor.chain().focus().setTextSelection({ from: base + a, to: base + b }).run()
        }, [from, to])
        // "Italic and Bold text": A over "Italic an" (0..9), B over "nd Bold text" (8..20).
        await select(0, 9)
        await commentWithKey(page, `A ${Math.random().toString(36).slice(2, 7)}`)
        await select(8, 20)
        await commentWithKey(page, `B ${Math.random().toString(36).slice(2, 7)}`)
        await page.mouse.move(5, 5)
        await still(page, '.ezco-mde-body li .ezco-mde-comment')
        await t.shot(page, 'overlap')
        const pieces = await page.evaluate(() => {
            const li = [...document.querySelectorAll('.ezco-mde-body li')].find((x) => x.textContent.includes('Italic') && x.textContent.includes('Bold'))
            return [...li.querySelectorAll('.ezco-mde-comment')].map((piece) => {
                const r = piece.getBoundingClientRect()
                const range = document.createRange()
                range.selectNodeContents(piece)
                const rects = [...range.getClientRects()]
                return { text: piece.textContent, cls: piece.className, left: r.left, top: r.top, textLeft: rects[0]?.left ?? 0, textRight: rects.at(-1)?.right ?? 0 }
            })
        })
        t.log('pieces', JSON.stringify(pieces))
        for (let i = 1; i < pieces.length; i++) {
            const [a, b] = [pieces[i - 1], pieces[i]]
            if (Math.abs(a.top - b.top) > 2) continue
            t.expect(b.left >= a.textRight - 0.5, `"${b.text}" (${b.cls}) starts at ${b.left.toFixed(1)}, over "${a.text}"’s last glyph at ${a.textRight.toFixed(1)}`)
        }
    },
})

scenarios.push({
    name: 'comments-3-critic-keyboard-focus',
    tags: ['comments', 'accept'],
    async run(t) {
        const page = await t.side('reader', '')
        await demoComment(page)
        const first = page.locator('.ezco-mde-body p', { hasText: 'Video and audio from the vault' }).first()
        const last = page.locator('.ezco-mde-body p', { hasText: 'Select some text and choose' }).first()
        await dragOver(page, first, 'Video and audio', 'anywhere else.', last)
        await commentWithKey(page, `Long ${Math.random().toString(36).slice(2, 7)}`)
        await page.keyboard.press('Escape')
        await showPanel(page)
        const longId = await page.evaluate(() => window.editor.storage.comments.comments().find((c) => c.body.startsWith('Long'))?.id)
        const focused = () => page.evaluate(() => {
            const a = document.activeElement
            return { tag: a?.tagName, cls: a?.className ?? '', text: a?.textContent?.trim().slice(0, 30) ?? '', inCard: !!a?.closest('.ezco-mde-comment-card') }
        })
        t.step('the long card looked at by the keyboard (focus), Show more pressed with Enter')
        await panelCard(page, longId).focus()
        await t.within(page, () => page.evaluate((cid) => window.editor.storage.comments.active() === cid, longId), 3000, 'the card looked at')
        const more = panelCard(page, longId).locator('.ezco-mde-comment-quoted .ezco-mde-comment-more').first()
        await t.within(page, async () => (await more.isVisible()), 3000, 'Show more')
        await more.focus()
        await page.keyboard.press('Enter')
        await t.within(page, () => page.evaluate((cid) => document.querySelector(`.ezco-mde-comment-card[data-comment="${CSS.escape(cid)}"] .ezco-mde-comment-quoted .ezco-mde-comment-more`)?.textContent === 'Show less', longId), 3000, 'Show less')
        const afterMore = await focused()
        t.log('after Show more', JSON.stringify(afterMore))
        t.expect(afterMore.inCard, `the focus stays in the card after Show more (${JSON.stringify(afterMore)})`)
    },
})

scenarios.push({
    name: 'comments-3-critic-resolved-hover',
    tags: ['comments', 'accept'],
    async run(t) {
        const page = await t.side('reader', '')
        const id = await openDemoThread(page)
        t.step('the demo’s comment resolved from its menu')
        await clickOn(page, ownControl(page, id, '.ezco-mde-comment-menu-button'))
        await t.within(page, () => menuOf(page), 3000, 'the comment’s menu')
        await clickOn(page, page.locator('.ezco-mde-comment-menu [role^="menuitem"]', { hasText: 'Resolve' }).first())
        await t.within(page, () => page.evaluate((cid) => window.editor.storage.comments.comments().find((c) => c.id === cid)?.resolved && window.editor.storage.comments.open().length === 0, id), 5000, 'resolved, the card put away')
        const piece = page.locator('.ezco-mde-body .ezco-mde-comment.is-resolved').first()
        await piece.scrollIntoViewIfNeeded()
        await page.mouse.move(5, 5)
        await still(page, '.ezco-mde-body .ezco-mde-comment')
        const rest = await piece.evaluate((p) => getComputedStyle(p).backgroundColor)
        t.step('pointed at: still the resolved grey, not the asking amber')
        // (On its first line's words: the range wraps.)
        const at = await piece.evaluate((p) => {
            const r = p.getClientRects()[0]
            return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
        })
        await page.mouse.move(at.x, at.y)
        await t.within(page, () => page.evaluate(() => window.editor.storage.testing.state().comments?.hovered.length > 0), 3000, 'the range pointed at')
        await still(page, '.ezco-mde-body .ezco-mde-comment')
        const lit = await piece.evaluate((p) => ({ bg: getComputedStyle(p).backgroundColor, amber: getComputedStyle(p).getPropertyValue('--ezco-mde-comment-highlight-hover').trim() }))
        t.log('resolved', rest, JSON.stringify(lit))
        t.eq(lit.bg, rest, 'a resolved range keeps its grey when pointed at (as before m5: `.is-resolved:not(.is-active)` outranked `:hover`)')
        await page.mouse.move(5, 5)
    },
})

scenarios.push({
    name: 'comments-3-fix-shift-tab',
    tags: ['comments', 'accept'],
    async run(t) {
        const page = await t.side('reader', '')
        const { id } = await demoComment(page)
        t.step('a second thread, on "editing", the panel out')
        await dragOver(page, page.locator('.ezco-mde-body p', { hasText: 'Try editing' }).first(), 'editing', 'editing')
        await commentWithKey(page, `Tab ${Math.random().toString(36).slice(2, 7)}`)
        await showPanel(page)
        const other = await page.evaluate((cid) => window.editor.storage.comments.comments().find((c) => c.id !== cid)?.id, id)
        const where = () => page.evaluate(() => {
            const a = document.activeElement
            return { tag: a?.tagName, card: a?.closest('.ezco-mde-comment-card')?.dataset.comment ?? null }
        })
        t.step('the later card focused; Shift+Tab until the focus leaves it: into the card above, not the page')
        await panelCard(page, other).focus()
        await t.within(page, () => page.evaluate((cid) => window.editor.storage.comments.active() === cid, other), 3000, 'the card looked at')
        let now = await where()
        for (let i = 0; i < 12 && now.card === other; i++) {
            await page.keyboard.press('Shift+Tab')
            await frames(page)
            now = await where()
        }
        t.log('after Shift+Tab', JSON.stringify(now))
        t.eq(now.card, id, 'the focus in the card above')
        await t.within(page, () => page.evaluate((cid) => window.editor.storage.comments.active() === cid, id), 3000, 'that card looked at')
        await frames(page)
        t.eq((await where()).card, id, 'and still there once it is drawn again')
    },
})

// ==============================================================================
// The acceptance pass (Opus, 2026-11-06): the items as the maintainer tries
// them, and at most three neighbours each (`comments-3-acc-*`;
// docs/agent-2026-10-26/m5-acceptance.md, "comments-3").
// ==============================================================================

const rnd = () => Math.random().toString(36).slice(2, 7)
const idOf = (page, words) => waitFor(page, () => page.evaluate((w) => window.editor.storage.comments.comments().find((c) => c.body.includes(w))?.id ?? null, words), 10_000, `the comment "${words}"`)
const activeIs = (page, id) => waitFor(page, () => page.evaluate((cid) => window.editor.storage.comments.active() === cid, id), 3000, 'the card looked at')
const demoReady = (page) => waitFor(page, () => page.evaluate(() => window.editor.storage.comments.comments().length > 0), 15_000, 'the demo’s comments')

/** Every piece of comment `id`'s range in the note: text, tint, box, the
 *  right edge of its own glyphs, its margins. */
const rangePieces = (page, id) =>
    page.evaluate((cid) => [...document.querySelectorAll('.ezco-mde-body .ezco-mde-comment')].filter((el) => (el.dataset.comments ?? el.dataset.comment ?? '').includes(cid) || el.closest('[data-comments]')?.dataset.comments?.includes(cid)).map((piece) => {
        const r = piece.getBoundingClientRect()
        const range = document.createRange()
        range.selectNodeContents(piece)
        const rects = [...range.getClientRects()]
        const cs = getComputedStyle(piece)
        return { text: piece.textContent, tag: piece.parentElement.tagName, bg: cs.backgroundColor, left: r.left, right: r.right, top: r.top, textRight: rects.at(-1)?.right ?? 0, margin: [cs.marginLeft, cs.marginRight].join(' ') }
    }), id)

/** All the pieces under `scope` (a locator) with their tint. */
const piecesIn = (locator) =>
    locator.evaluate((el) => [...el.querySelectorAll('.ezco-mde-comment')].map((piece) => {
        const r = piece.getBoundingClientRect()
        const range = document.createRange()
        range.selectNodeContents(piece)
        const rects = [...range.getClientRects()]
        const cs = getComputedStyle(piece)
        return { text: piece.textContent, in: piece.parentElement.tagName, bg: cs.backgroundColor, left: r.left, right: r.right, top: r.top, textRight: rects.at(-1)?.right ?? 0, margins: `${cs.marginLeft} ${cs.marginRight}`, data: piece.getAttribute('data-comments') ?? piece.getAttribute('data-comment') }
    }))

/** Consecutive pieces on one line: none starts before the glyphs of the one
 *  before it end (the -3px margin that clipped an <em>'s last letter). */
function noOverlap(t, pieces) {
    for (let i = 1; i < pieces.length; i++) {
        const [a, b] = [pieces[i - 1], pieces[i]]
        if (Math.abs(a.top - b.top) > 2) continue
        t.expect(b.left >= a.textRight - 0.5, `"${b.text}" (in ${b.in}) starts at ${b.left.toFixed(1)}, over "${a.text}" (in ${a.in}) ending at ${a.textRight.toFixed(1)}`)
    }
}

async function hoverCentre(page, locator) {
    const box = await locator.boundingBox()
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
}

async function hoverLightsAll(t, page, scope, piece, label) {
    await page.mouse.move(5, 5)
    await still(page, '.ezco-mde-body .ezco-mde-comment')
    const rest = await piecesIn(scope)
    await hoverCentre(page, piece)
    await t.within(page, async () => (await piecesIn(scope)).some((p, i) => p.bg !== rest[i]?.bg), 3000, `the hover’s tint (${label})`)
    await still(page, '.ezco-mde-body .ezco-mde-comment')
    const lit = await piecesIn(scope)
    t.log(label, JSON.stringify(lit.map((p) => [p.text, p.in, p.bg, p.margins])))
    // Lit alike: one tint over the whole range, and not the rest's (a
    // piece already at the deeper overlap tint may keep it).
    t.expect(lit.length > 1 && new Set(lit.map((p) => p.bg)).size === 1 && lit.some((p, i) => p.bg !== rest[i].bg), `${label}: every piece lit alike (${JSON.stringify(lit.map((p, i) => [p.text, rest[i].bg, p.bg]))})`)
    return { rest, lit }
}

// --- Item 1 -------------------------------------------------------------------

scenarios.push({
    name: 'comments-3-acc-1-hover-strong',
    tags: ['comments', 'accept'],
    async run(t) {
        const page = await t.side('reader', '')
        await demoReady(page)
        t.step('a drag over "supports Markdown syntax" (a <strong> inside), ⌘⌥M')
        const p = page.locator('.ezco-mde-body p', { hasText: 'This editor supports' }).first()
        await dragOver(page, p, 'supports', 'syntax')
        await commentWithKey(page, `Strong ${rnd()}`)
        await page.keyboard.press('ArrowRight')
        const pieces = await piecesIn(p)
        t.log('pieces', JSON.stringify(pieces))
        t.eq(pieces.map((x) => x.text).join(''), 'supports Markdown syntax', 'the range’s pieces')
        noOverlap(t, pieces)
        await t.shot(page, 'rest')
        t.step('hover the <strong> piece: the whole range lit')
        await hoverLightsAll(t, page, p, p.locator('strong .ezco-mde-comment, .ezco-mde-comment strong').first(), 'on Markdown')
        await t.shot(page, 'hover-strong')
        t.step('hover the plain end: the whole range lit')
        await hoverLightsAll(t, page, p, p.locator('.ezco-mde-comment', { hasText: 'synta' }).last(), 'on syntax')
        noOverlap(t, await piecesIn(p))
        await t.shot(page, 'hover-plain')
    },
})

scenarios.push({
    name: 'comments-3-acc-1n-two-items',
    tags: ['comments', 'accept'],
    async run(t) {
        const page = await t.side('reader', '')
        await demoReady(page)
        t.step('neighbour: a drag from "Paragraphs" to "Headings" (two list items)')
        const a = page.locator('.ezco-mde-body li', { hasText: 'Paragraphs' }).first()
        const b = page.locator('.ezco-mde-body li', { hasText: 'Headings' }).first()
        await dragOver(page, a, 'Paragraphs', 'Headings', b)
        await commentWithKey(page, `Items ${rnd()}`)
        await page.keyboard.press('ArrowRight')
        const ul = page.locator('.ezco-mde-body ul', { hasText: 'Paragraphs' }).first()
        t.step('hover "Paragraphs": "Headings" lit too')
        await hoverLightsAll(t, page, ul, a.locator('.ezco-mde-comment').first(), 'on Paragraphs')
        await t.shot(page, 'hover')
    },
})

scenarios.push({
    name: 'comments-3-acc-1n-links',
    tags: ['comments', 'accept'],
    async run(t) {
        const page = await t.side('reader', '')
        await demoReady(page)
        t.step('neighbour: a drag over "auto-detected example.com and manual" (two links)')
        const li = page.locator('.ezco-mde-body li', { hasText: 'auto-detected' }).first()
        await dragOver(page, li, 'auto-detected', 'manual')
        await commentWithKey(page, `Links ${rnd()}`)
        await page.keyboard.press('ArrowRight')
        const pieces = await piecesIn(li)
        t.log('pieces', JSON.stringify(pieces))
        noOverlap(t, pieces)
        t.step('hover the link "example.com": the whole range lit')
        await hoverLightsAll(t, page, li, li.locator('a', { hasText: 'example.com' }).first(), 'on the link')
        await t.shot(page, 'hover')
    },
})

scenarios.push({
    name: 'comments-3-acc-1n-nested',
    tags: ['comments', 'accept'],
    async run(t) {
        const page = await t.side('reader', '')
        await demoReady(page)
        t.step('neighbour: comment A over "Italic and Bold text", comment B over "Bold" inside it')
        const li = page.locator('.ezco-mde-body li', { hasText: 'Italic and Bold' }).first()
        await dragOver(page, li, 'Italic', 'text')
        const a = `Outer ${rnd()}`
        await commentWithKey(page, a)
        await page.keyboard.press('ArrowRight')
        // A double click selects the word (a drag starting on commented text
        // is taken by the comment).
        const bold = await edgeOf(li, 'Bold', false)
        await page.mouse.dblclick(bold.x + 6, bold.y)
        await drawn(page)
        const b = `Inner ${rnd()}`
        await commentWithKey(page, b)
        await page.keyboard.press('ArrowRight')
        const ids = [await idOf(page, a), await idOf(page, b)]
        await page.mouse.move(5, 5)
        await still(page, '.ezco-mde-body .ezco-mde-comment')
        const rest = await piecesIn(li)
        t.log('rest', JSON.stringify(rest.map((p) => [p.text, p.bg, p.data])))
        noOverlap(t, rest)
        await t.shot(page, 'rest')
        t.step('B’s tag pointed at: "Bold" lit, "Italic" not')
        const tags = await page.evaluate(() => [...document.querySelectorAll('.ezco-mde-body li .ezco-mde-comment-tag')].map((x) => x.dataset.comments))
        t.log('tags', JSON.stringify(tags))
        const bTag = li.locator('.ezco-mde-comment-tag').filter({ has: page.locator(`xpath=self::*[contains(@data-comments, ${JSON.stringify(ids[1])})]`) }).first()
        if (await bTag.count()) {
            await hoverCentre(page, bTag)
            await t.within(page, async () => (await piecesIn(li)).some((p, i) => p.bg !== rest[i].bg), 3000, 'a tint')
            await still(page, '.ezco-mde-body .ezco-mde-comment')
            const lit = await piecesIn(li)
            t.log('B lit', JSON.stringify(lit.map((p) => [p.text, p.bg])))
            const italic = lit.findIndex((p) => p.text.includes('talic'))
            const boldAt = lit.findIndex((p) => p.text.includes('Bold'))
            t.expect(lit[boldAt].bg !== rest[boldAt].bg, `"Bold" visibly lit by B’s tag (${rest[boldAt].bg} → ${lit[boldAt].bg})`)
            t.expect(lit[italic].bg === rest[italic].bg, `"Italic" not lit by B (${rest[italic].bg} → ${lit[italic].bg})`)
            await t.shot(page, 'hover-inner-tag')
        } else t.expect(false, `B has a tag of its own (${JSON.stringify(tags)})`)
        t.step('"Italic" pointed at: all of A lit, "Bold" included')
        await hoverLightsAll(t, page, li, li.locator('.ezco-mde-comment', { hasText: 'talic' }).first(), 'on Italic')
        await t.shot(page, 'hover-outer')
    },
})

// --- Item 2 and 7c: the reply field, two people -------------------------------

/** The open card's reply field (the thread's), its avatar and its text. */
const fieldOf = (page, scope = '.ezco-mde-comment-card') =>
    page.evaluate((sel) => {
        const card = [...document.querySelectorAll(sel)].find((c) => !c.hidden && c.getBoundingClientRect().height > 0 && c.querySelector('.ezco-mde-comment-reply'))
        const foot = card?.querySelector('.ezco-mde-comment-reply')
        if (!foot) return null
        const top = card.getBoundingClientRect().top
        const box = (el) => {
            if (!el) return null
            const r = el.getBoundingClientRect()
            return { left: Math.round(r.left), top: Math.round(r.top - top), screenBottom: Math.round(r.bottom), width: Math.round(r.width), height: Math.round(r.height), visible: getComputedStyle(el).visibility !== 'hidden' && Number(getComputedStyle(el).opacity) > 0 }
        }
        const field = foot.querySelector('.ezco-mde-comment-reply-field') ?? foot.querySelector('.ezco-mde-comment-input')
        const ph = card.querySelector('.ezco-mde-comment-reply [data-placeholder]')?.dataset.placeholder ?? field?.getAttribute('placeholder') ?? field?.textContent ?? ''
        return { avatar: box(foot.querySelector('.ezco-mde-comment-avatar')), field: box(field), placeholder: ph.trim(), replyTo: document.querySelectorAll('.ezco-mde-comment-reply-to').length, text: document.body.innerText.match(/Reply to @\S+/)?.[0] ?? null, focused: !!document.activeElement?.closest('.ezco-mde-comment-reply'), buttons: [...card.querySelectorAll('.ezco-mde-comment-reply button')].map((b) => b.textContent.trim()), submit: box([...card.querySelectorAll('.ezco-mde-comment-reply button')].find((b) => b.getAttribute('aria-label') === 'Reply')), frameBottom: Math.round((document.querySelector('.mac-window') ?? document.body).getBoundingClientRect().bottom) }
    }, scope)

scenarios.push({
    name: 'comments-3-acc-2-two-people',
    tags: ['comments', 'share', 'accept'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        t.step('the host comments on "together"')
        await selectWord(host, 'together')
        const said = `Host asks ${rnd()}`
        await commentWithKey(host, said)
        const id = await idOf(peer, said)
        t.step('the peer opens it by its tag and presses Reply…')
        const { tag } = await tagOf(peer, said)
        await clickOn(peer, tag)
        await t.within(peer, async () => (await cardsOf(peer)).length === 1, 5000, 'the card on the peer')
        const before = await fieldOf(peer)
        t.log('peer field', JSON.stringify(before))
        await t.shot(peer, 'peer-field')
        await clickOn(peer, peer.locator('.ezco-mde-comment-reply-field').first())
        await t.within(peer, async () => (await fieldOf(peer))?.focused, 3000, 'the field takes the caret')
        const typing = await fieldOf(peer)
        t.log('peer typing', JSON.stringify(typing))
        t.eq(typing.replyTo, 0, 'no ezco-mde-comment-reply-to')
        t.eq(typing.text, null, 'no "Reply to @…" text')
        t.expect(!/@|host|reply to/i.test(typing.placeholder), `the placeholder names nobody (${JSON.stringify(typing.placeholder)})`)
        await t.shot(peer, 'peer-typing')
        const answer = `Peer answers ${rnd()}`
        await typeKeys(peer, answer)
        await peer.keyboard.press('Control+Enter')
        await t.within(host, () => host.evaluate(([cid, w]) => window.editor.storage.comments.comments().find((c) => c.id === cid)?.replies.some((r) => r.body.includes(w)), [id, answer]), 15_000, 'the peer’s reply on the host')
        t.step('the host opens the thread (a reply by someone else in it) and presses Reply…')
        const hostTag = (await tagOf(host, said)).tag
        await clickOn(host, hostTag)
        await t.within(host, async () => (await cardsOf(host)).length === 1, 5000, 'the card on the host')
        await clickOn(host, host.locator('.ezco-mde-comment-reply-field').first())
        await t.within(host, async () => (await fieldOf(host))?.focused, 3000, 'the field takes the caret')
        const hostField = await fieldOf(host)
        t.log('host typing', JSON.stringify(hostField))
        t.eq(hostField.replyTo, 0, 'host: no ezco-mde-comment-reply-to')
        t.expect(!/@|peer|reply to/i.test(hostField.placeholder), `host: the placeholder names nobody (${JSON.stringify(hostField.placeholder)})`)
        await t.shots('both-typing')
        t.step('neighbour: Reply by the peer’s reply’s byline (a reply to the reply)')
        await host.keyboard.press('Escape')
        const replyId = await host.evaluate(([cid, w]) => window.editor.storage.comments.comments().find((c) => c.id === cid)?.replies.find((r) => r.body.includes(w))?.id, [id, answer])
        const bubble = host.locator(`.ezco-mde-comment-message[data-comment="${replyId.replace(/"/g, '\\"')}"] > .ezco-mde-comment-bubble`).first()
        await hoverCentre(host, bubble)
        t.log('reply bubble buttons', JSON.stringify(await bubble.evaluate((el) => [...el.querySelectorAll('button')].map((x) => [x.className, x.textContent.trim(), x.getAttribute('aria-label'), x.title]))))
        const replyBtn = bubble.getByRole('button', { name: /^Reply/ }).first()
        await t.within(host, async () => (await replyBtn.count()) > 0 && (await replyBtn.isVisible()), 3000, 'Reply by the reply’s byline')
        await clickOn(host, replyBtn)
        const nested = await t.within(host, () => host.evaluate(() => {
            const input = document.activeElement?.closest('.ezco-mde-comment-input')
            if (!input) return null
            return { placeholder: input.querySelector('[data-placeholder]')?.dataset.placeholder ?? '', replyTo: document.querySelectorAll('.ezco-mde-comment-reply-to').length, text: document.body.innerText.match(/Reply to @\S+/)?.[0] ?? null }
        }), 3000, 'a field for the reply’s reply')
        t.log('nested', JSON.stringify(nested))
        t.expect(nested && nested.replyTo === 0 && !nested.text && !/@/.test(nested.placeholder), `the reply’s reply field names nobody (${JSON.stringify(nested)})`)
        await t.shot(host, 'nested-field')
    },
})

// --- Item 3 -------------------------------------------------------------------

scenarios.push({
    name: 'comments-3-acc-3-active-card',
    tags: ['comments', 'accept'],
    async run(t) {
        const page = await t.side('reader', '')
        const { id } = await demoComment(page)
        await dragOver(page, page.locator('.ezco-mde-body p', { hasText: 'Try editing' }).first(), 'editing', 'editing')
        const card = `Card ${rnd()}`
        await commentWithKey(page, card)
        const other = await idOf(page, card)
        await showPanel(page)
        const bgOf = (cid) => panelCard(page, cid).evaluate((c) => ({ active: c.classList.contains('is-active'), bg: getComputedStyle(c).backgroundColor, bubbles: [...c.querySelectorAll('.ezco-mde-comment-bubble')].map((b) => getComputedStyle(b).backgroundColor) }))
        const bare = (x) => /rgba\(0, 0, 0, 0\)|transparent/.test(x)
        t.step('the demo card clicked (on its text)')
        await clickOn(page, panelCard(page, id).locator('.ezco-mde-comment-author').first())
        await activeIs(page, id)
        await page.mouse.move(5, 5)
        await still(page, '.ezco-mde-comment-margin')
        const a = await bgOf(id)
        t.log('active', JSON.stringify(a))
        t.expect(a.active && bare(a.bg), `the active card bare (${a.bg})`)
        await t.shot(page, 'active')
        t.step('neighbour: the other card pointed at while this one is active')
        await hoverCentre(page, panelCard(page, other).locator('.ezco-mde-comment-author').first())
        await still(page, '.ezco-mde-comment-margin')
        const h = await bgOf(other)
        t.log('hovered', JSON.stringify(h))
        t.expect(bare(h.bg), `a pointed-at card bare too (${h.bg})`)
        await t.shot(page, 'hover-other')
        t.step('neighbour: the other card looked at by Tab (the keyboard)')
        await page.mouse.move(5, 5)
        await panelCard(page, id).focus()
        let moved = false
        for (let i = 0; i < 15 && !moved; i++) {
            await page.keyboard.press('Tab')
            await frames(page)
            moved = await page.evaluate((cid) => window.editor.storage.comments.active() === cid, other)
        }
        t.expect(moved, 'Tab reaches the other card and looks at it')
        await still(page, '.ezco-mde-comment-margin')
        const k = await bgOf(other)
        t.log('keyboard', JSON.stringify(k))
        t.expect(k.active && bare(k.bg), `the keyboard’s active card bare (${k.bg})`)
        await t.shot(page, 'keyboard')
    },
})

// --- Items 4, 5 and 7f: the menus ---------------------------------------------

/** Open the chevron of message `id` (hovering its bubble first) and read. */
async function menuFor(t, page, id) {
    const bubble = page.locator(`.ezco-mde-comment-message[data-comment="${id.replace(/"/g, '\\"')}"] > .ezco-mde-comment-bubble`).first()
    await hoverCentre(page, bubble)
    const button = bubble.locator('.ezco-mde-comment-menu-button').first()
    if (!(await button.count())) return null
    await clickOn(page, button)
    return t.within(page, () => menuOf(page), 3000, 'the menu')
}

scenarios.push({
    name: 'comments-3-acc-4-menus',
    tags: ['comments', 'accept'],
    async run(t) {
        const page = await t.side('reader', '')
        const { id, tag } = await demoComment(page)
        t.step('the thread opened from its tag (panel put away): the comment’s chevron')
        await clickOn(page, tag)
        await t.within(page, async () => (await cardsOf(page)).length === 1, 3000, 'the card')
        const floating = await menuFor(t, page, id)
        t.log('floating menu', JSON.stringify(floating))
        const line = (floating ?? []).join(' ')
        t.expect(/^Reply React \|/.test(line), `Reply and React first (${line})`)
        t.expect(/\| Edit Resolve Delete( \||$)/.test(line), `Edit, Resolve, Delete one group (${line})`)
        t.expect(!/Open as file/.test(line), 'no Open as file')
        await t.shot(page, 'menu-floating')
        t.step('item 5: Resolve from the group, then the menu again says Reopen in its place')
        await clickOn(page, page.locator('.ezco-mde-comment-menu [role^="menuitem"]', { hasText: 'Resolve' }).first())
        await t.within(page, () => page.evaluate((cid) => window.editor.storage.comments.comments().find((c) => c.id === cid)?.resolved, id), 5000, 'resolved')
        if (!(await cardsOf(page)).length) {
            await clickOn(page, (await tagOf(page, 'Even to tools')).tag)
            await t.within(page, async () => (await cardsOf(page)).length === 1, 3000, 'the card again')
        }
        const after = await menuFor(t, page, id)
        t.log('after resolve', JSON.stringify(after))
        t.expect(/\| Edit Reopen Delete( \||$)/.test((after ?? []).join(' ')), `Reopen in Resolve’s place (${JSON.stringify(after)})`)
        await clickOn(page, page.locator('.ezco-mde-comment-menu [role^="menuitem"]', { hasText: 'Reopen' }).first())
        await t.within(page, () => page.evaluate((cid) => !window.editor.storage.comments.comments().find((c) => c.id === cid)?.resolved, id), 5000, 'reopened')
        t.step('item 7f: Reply from the menu puts the caret in the thread’s field')
        if (!(await cardsOf(page)).length) {
            await clickOn(page, (await tagOf(page, 'Even to tools')).tag)
            await t.within(page, async () => (await cardsOf(page)).length === 1, 3000, 'the card again')
        }
        await menuFor(t, page, id)
        await clickOn(page, page.locator('.ezco-mde-comment-menu [role^="menuitem"]', { hasText: /^Reply$/ }).first())
        await t.within(page, async () => (await fieldOf(page))?.focused, 3000, 'the reply field focused')
        const foot = await page.evaluate(() => document.querySelectorAll('.ezco-mde-comment-reply .ezco-mde-comment-menu-button').length)
        t.eq(foot, 0, 'item 4: the composer has no chevron')
        const words = `Menu reply ${rnd()}`
        await typeKeys(page, words)
        await page.keyboard.press('Control+Enter')
        const replyId = await waitFor(page, () => page.evaluate(([cid, w]) => window.editor.storage.comments.comments().find((c) => c.id === cid)?.replies.find((r) => r.body.includes(w))?.id ?? null, [id, words]), 10_000, 'the reply')
        t.step('item 7f: React from the menu opens the reactions')
        await menuFor(t, page, id)
        await clickOn(page, page.locator('.ezco-mde-comment-menu [role^="menuitem"]', { hasText: /^React/ }).first())
        await t.within(page, () => page.evaluate(() => !!document.querySelector('.ezco-mde-reactions')), 3000, 'the reactions to give')
        await t.shot(page, 'react-from-menu')
        await page.keyboard.press('Escape')
        t.step('neighbour: one’s own reply’s menu: no Open as file, Edit and Delete')
        const replyMenu = await menuFor(t, page, replyId)
        t.log('reply menu', JSON.stringify(replyMenu))
        t.expect(replyMenu && !replyMenu.includes('Open as file') && replyMenu.includes('Edit') && replyMenu.includes('Delete'), `a reply’s menu (${JSON.stringify(replyMenu)})`)
        await t.shot(page, 'reply-menu')
        await page.keyboard.press('Escape')
        t.step('neighbour: the panel’s card, its chevron, walked with the arrow keys')
        await page.keyboard.press('Escape')
        await showPanel(page)
        await clickOn(page, panelCard(page, id).locator('.ezco-mde-comment-author').first())
        await activeIs(page, id)
        const panelMenu = await menuFor(t, page, id)
        t.log('panel menu', JSON.stringify(panelMenu))
        t.expect(panelMenu && /^Reply React \| Edit Resolve Delete/.test(panelMenu.join(' ')) && !panelMenu.includes('Open as file'), `the panel’s menu (${JSON.stringify(panelMenu)})`)
        const walked = []
        for (let i = 0; i < 6; i++) {
            await page.keyboard.press('ArrowDown')
            walked.push(await page.evaluate(() => document.activeElement?.textContent?.trim() ?? ''))
        }
        t.log('walked', JSON.stringify(walked))
        t.expect(walked.includes('Edit') && walked.includes('Delete'), `the arrows walk the items (${JSON.stringify(walked)})`)
        await t.shot(page, 'menu-panel')
        await page.keyboard.press('Escape')
        t.step('neighbour: the palette has no "Open as file"')
        await page.mouse.click(5, 300)
        await openPalette(page)
        await typeKeys(page, 'Open as file')
        await answered(page).catch(() => {})
        const rows = (await titleBarOf(page))?.rows ?? []
        t.log('palette rows', JSON.stringify(rows))
        t.expect(!rows.some((r) => /open as file/i.test(typeof r === 'string' ? r : JSON.stringify(r))), `no Open as file in the palette (${JSON.stringify(rows)})`)
        await t.shot(page, 'palette')
        await page.keyboard.press('Escape')
    },
})

// --- Item 6: the spotlight ----------------------------------------------------

/** How strongly `el` shows: its opacity times its ancestors', and its
 *  text colour's distance from the note's background. */
const strengthOf = (page, which) =>
    page.evaluate((w) => {
        const probe = (value) => {
            const ctx = document.createElement('canvas').getContext('2d')
            ctx.fillStyle = value
            ctx.fillRect(0, 0, 1, 1)
            return [...ctx.getImageData(0, 0, 1, 1).data]
        }
        const body = document.querySelector('.ezco-mde-body')
        const bg = probe(getComputedStyle(body).getPropertyValue('--ezco-mde-bg').trim() || getComputedStyle(document.body).backgroundColor || 'white')
        const of = (el) => {
            if (!el) return null
            let o = 1
            let filter = ''
            for (let x = el; x && x !== document.documentElement; x = x.parentElement) {
                const cs = getComputedStyle(x)
                o *= Number(cs.opacity)
                if (cs.filter !== 'none') filter += cs.filter
            }
            const fg = probe(getComputedStyle(el).color)
            const ink = Math.hypot(...fg.slice(0, 3).map((v, i) => v - bg[i])) / Math.hypot(255, 255, 255)
            return { opacity: +o.toFixed(2), ink: +(ink * (fg[3] / 255)).toFixed(2), strength: +(o * ink).toFixed(2), filter, bg: getComputedStyle(el).backgroundColor }
        }
        const find = (sel, text) => [...document.querySelectorAll(sel)].find((x) => !text || x.textContent.includes(text))
        return {
            js: of(find('.ezco-mde-body .cm-editor .cm-line', 'function greet')),
            python: of(find('.ezco-mde-body .cm-editor .cm-line', 'def add')),
            table: of(find('.ezco-mde-body td, .ezco-mde-body th', 'Cell 5')),
            heading: of(find('.ezco-mde-body h3', 'Tables')),
            other: of(find('.ezco-mde-body .ezco-mde-comment', w.other)),
            mine: of(find('.ezco-mde-body .ezco-mde-comment', w.mine)),
            otherTag: of(find('.ezco-mde-body .ezco-mde-comment-tag:not(.is-open)')),
        }
    }, which)

scenarios.push({
    name: 'comments-3-acc-6-spotlight',
    tags: ['comments', 'accept'],
    async run(t) {
        const page = await t.side('reader', '')
        await demoReady(page)
        t.step('two threads: on "Lazily-loaded" (between the code windows) and on "Reference and change files"')
        const lsp = page.locator('.ezco-mde-body p', { hasText: 'Lazily-loaded' }).first()
        await dragOver(page, lsp, 'Lazily-loaded', 'support')
        const mine = `Mine ${rnd()}`
        await commentWithKey(page, mine)
        const vfs = page.locator('.ezco-mde-body p', { hasText: 'Reference and change files' }).first()
        await dragOver(page, vfs, 'Reference', 'files')
        await commentWithKey(page, `Other ${rnd()}`)
        await page.keyboard.press('ArrowRight')
        await lsp.scrollIntoViewIfNeeded()
        await page.mouse.move(5, 5)
        await still(page, '.ezco-mde-body .ezco-mde-comment')
        const which = { mine: 'azily-loaded', other: 'eference and' }
        const rest = await strengthOf(page, which)
        t.log('rest', JSON.stringify(rest))
        t.step('my thread opened from its tag (panel put away): code windows, table, the other thread recede')
        await clickOn(page, (await tagOf(page, mine)).tag)
        await t.within(page, async () => (await cardsOf(page)).length === 1, 3000, 'the card')
        await page.mouse.move(5, 5)
        await still(page, '.ezco-mde-body, .ezco-mde-body *', { subtree: false })
        const lit = await strengthOf(page, which)
        t.log('spotlit', JSON.stringify(lit))
        const receded = (k) => lit[k] && rest[k] && lit[k].strength <= rest[k].strength * 0.7
        for (const k of ['js', 'python', 'table', 'heading', 'other']) t.expect(receded(k), `${k} recedes (${JSON.stringify(rest[k])} → ${JSON.stringify(lit[k])})`)
        t.expect(lit.other?.bg !== rest.other?.bg, `the other thread’s tint recedes (${rest.other?.bg} → ${lit.other?.bg})`)
        t.expect(lit.mine && lit.mine.strength >= rest.mine.strength * 0.95, `my thread’s words stay (${JSON.stringify(lit.mine)})`)
        await t.shot(page, 'spotlit-floating')
        t.step('neighbour: the panel open, my card looked at: the same, and the other card recedes')
        await page.keyboard.press('Escape')
        await showPanel(page)
        const myId = await idOf(page, mine)
        await panelCard(page, myId).scrollIntoViewIfNeeded()
        await clickOn(page, panelCard(page, myId).locator('.ezco-mde-comment-author').first())
        await activeIs(page, myId)
        await page.mouse.move(5, 5)
        await still(page, '.ezco-mde-body, .ezco-mde-body *, .ezco-mde-comment-margin, .ezco-mde-comment-card', { subtree: false })
        const panelLit = await strengthOf(page, which)
        t.log('panel spotlit', JSON.stringify(panelLit))
        for (const k of ['js', 'python', 'table', 'other']) t.expect(panelLit[k] && panelLit[k].strength <= rest[k].strength * 0.7, `panel: ${k} recedes (${JSON.stringify(rest[k])} → ${JSON.stringify(panelLit[k])})`)
        const otherCard = await page.evaluate((cid) => {
            const c = [...document.querySelectorAll('.ezco-mde-comment-margin .ezco-mde-comment-card')].find((x) => x.dataset.comment !== cid && x.getBoundingClientRect().height > 0)
            return c ? Number(getComputedStyle(c).opacity) : null
        }, myId)
        t.expect(otherCard !== null && otherCard <= 0.6, `panel: another card recedes (${otherCard})`)
        await t.shot(page, 'spotlit-panel')
    },
})

// --- Item 7a: the quote -------------------------------------------------------

const quoteIn = (page, id) =>
    page.evaluate((cid) => {
        const card = document.querySelector(`.ezco-mde-comment-margin .ezco-mde-comment-card[data-comment="${CSS.escape(cid)}"]`)
        const q = card?.querySelector('.ezco-mde-comment-quoted')
        if (!q) return null
        const text = q.querySelector('.ezco-mde-comment-quoted-text') ?? q
        const cs = getComputedStyle(text)
        const line = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.4
        const more = q.querySelector('.ezco-mde-comment-more')
        const mono = [...text.querySelectorAll('*')].some((x) => /mono/i.test(getComputedStyle(x).fontFamily))
        const first = card.querySelector('.ezco-mde-comment-bubble')
        return { text: text.textContent, italic: cs.fontStyle, lines: Math.round(text.getBoundingClientRect().height / line), clipped: text.scrollWidth > text.clientWidth + 1 || text.scrollHeight > text.clientHeight + 1, more: more && !more.hidden && more.getBoundingClientRect().height > 0 ? more.textContent.trim() : null, mono, inFirstBubble: !!first?.contains(q) }
    }, id)

async function quoteCase(t, page, id, label, { expectMore = false, expectText = null, expectMono = false } = {}) {
    await panelCard(page, id).scrollIntoViewIfNeeded()
    await page.mouse.move(5, 5)
    const rest = await t.within(page, () => quoteIn(page, id), 3000, `${label}: the quote`)
    t.log(`${label} rest`, JSON.stringify(rest))
    t.expect(rest?.inFirstBubble, `${label}: in the comment’s own bubble`)
    t.eq(rest?.italic, 'italic', `${label}: italic`)
    t.eq(rest?.lines, 1, `${label}: one line at rest`)
    if (expectText) t.expect(expectText.test(rest?.text ?? ''), `${label}: reads ${expectText} (${JSON.stringify(rest?.text)})`)
    if (expectMono) t.expect(rest?.mono, `${label}: the code in monospace`)
    await t.shot(page, `${label}-rest`)
    await clickOn(page, panelCard(page, id).locator('.ezco-mde-comment-author').first())
    await activeIs(page, id)
    const open = await t.within(page, async () => {
        const q = await quoteIn(page, id)
        return q && (q.lines > 1 || !q.clipped) ? q : null
    }, 3000, `${label}: the quote open`)
    t.log(`${label} open`, JSON.stringify(open))
    if (expectMore) {
        t.eq(open?.more, 'Show more', `${label}: Show more under a long quote`)
        t.expect(open?.lines > 1 && open?.lines <= 5, `${label}: a few lines (${open?.lines})`)
        await t.shot(page, `${label}-open`)
        await clickOn(page, panelCard(page, id).locator('.ezco-mde-comment-quoted .ezco-mde-comment-more').first())
        const full = await t.within(page, async () => {
            const q = await quoteIn(page, id)
            return q && q.lines > open.lines ? q : null
        }, 3000, `${label}: the whole quote`)
        t.expect(full?.more === 'Show less' && !full?.clipped, `${label}: whole, Show less (${JSON.stringify(full)})`)
        await t.shot(page, `${label}-full`)
    } else {
        t.expect(open && !open.clipped, `${label}: whole once looked at (${JSON.stringify(open)})`)
        await t.shot(page, `${label}-open`)
    }
    await page.keyboard.press('Escape')
}

scenarios.push({
    name: 'comments-3-acc-7a-quote',
    tags: ['comments', 'accept'],
    async run(t) {
        const page = await t.side('reader', '')
        await demoReady(page)
        t.step('a comment over a sentence (the maintainer’s case)')
        const p = page.locator('.ezco-mde-body p', { hasText: 'A link in a sentence' }).first()
        await dragOver(page, p, 'A link', 'rests on it.')
        const s = `Sentence ${rnd()}`
        await commentWithKey(page, s)
        const sid = await idOf(page, s)
        await showPanel(page)
        await quoteCase(t, page, sid, 'sentence', { expectText: /^A link in a sentence, like the Open Graph protocol, shows its card when the pointer rests on it\.?$/ })
    },
})

scenarios.push({
    name: 'comments-3-acc-7an-table',
    tags: ['comments', 'accept'],
    async run(t) {
        const page = await t.side('reader', '')
        await demoReady(page)
        t.step('neighbour: a drag from "Tables" (the heading) into the table’s "Cell 2"')
        const h = page.locator('.ezco-mde-body h3', { hasText: 'Tables' }).first()
        const cell = page.locator('.ezco-mde-body td', { hasText: 'Cell 2' }).first()
        await dragOver(page, h, 'Tables', 'Cell 2', cell)
        const s = `Table ${rnd()}`
        await commentWithKey(page, s)
        const sid = await idOf(page, s)
        const quoted = await page.evaluate((cid) => window.editor.storage.comments.comments().find((c) => c.id === cid)?.target?.range, sid)
        t.log('range', JSON.stringify(quoted))
        await showPanel(page)
        await quoteCase(t, page, sid, 'table', { expectText: /Tables.*Header 1 · Header 2/ })
    },
})

scenarios.push({
    name: 'comments-3-acc-7an-code',
    tags: ['comments', 'accept'],
    async run(t) {
        const page = await t.side('reader', '')
        await demoReady(page)
        t.step('neighbour: a drag from "Codeblocks" over the code window to the paragraph after it')
        const h = page.locator('.ezco-mde-body h3', { hasText: 'Codeblocks' }).first()
        const after = page.locator('.ezco-mde-body li', { hasText: 'support registering' }).first()
        await dragOver(page, h, 'Codeblocks', 'mime', after)
        const s = `Code ${rnd()}`
        await commentWithKey(page, s)
        const sid = await idOf(page, s)
        await showPanel(page)
        await quoteCase(t, page, sid, 'code', { expectText: /Codeblocks.*function greet/, expectMono: true })
    },
})

scenarios.push({
    name: 'comments-3-acc-7an-long',
    tags: ['comments', 'accept'],
    async run(t) {
        const page = await t.side('reader', '')
        await demoReady(page)
        t.step('neighbour: a long range: from "Lazily-loaded" over the python window and the list to "filesystem."')
        // A window tall enough for the whole drag to be on screen (a drag
        // past the frame's edge is the harness guessing at autoscroll).
        await page.setViewportSize({ width: 1400, height: 1400 })
        await drawn(page)
        const a = page.locator('.ezco-mde-body p', { hasText: 'Lazily-loaded' }).first()
        const b = page.locator('.ezco-mde-body p', { hasText: 'Reference and change files' }).first()
        await dragOver(page, a, 'Lazily-loaded', 'filesystem.', b)
        const s = `Long ${rnd()}`
        await commentWithKey(page, s)
        const sid = await idOf(page, s)
        await showPanel(page)
        await quoteCase(t, page, sid, 'long', { expectMore: true })
    },
})

// --- Item 7b: replies behind their count --------------------------------------

/** Type a reply into the open card's field and post it. */
async function replyHere(page, words) {
    await clickOn(page, page.locator('.ezco-mde-comment-card:not([hidden]) .ezco-mde-comment-reply-field').first())
    await waitFor(page, async () => (await fieldOf(page))?.focused, 3000, 'the field takes the caret')
    await typeKeys(page, words)
    await page.keyboard.press('Control+Enter')
    await waitFor(page, () => page.evaluate((w) => window.editor.storage.comments.comments().some((c) => c.replies?.some((r) => r.body.includes(w))), words), 10_000, 'the reply posted')
    await idle(page)
}

const threadIn = (page, id) => page.evaluate((cid) => {
    const card = document.querySelector(`.ezco-mde-comment-margin:not(.is-floating) .ezco-mde-comment-card[data-comment="${CSS.escape(cid)}"]`)
    if (!card) return null
    const shown = (el) => !!el && el.getBoundingClientRect().height > 0
    return { replies: [...card.querySelectorAll('.ezco-mde-comment-message.is-reply')].filter(shown).length, summary: card.querySelector('.ezco-mde-comment-replies-summary')?.textContent?.trim() ?? null, field: shown(card.querySelector('.ezco-mde-comment-reply')) }
}, id)

scenarios.push({
    name: 'comments-3-acc-7b-replies',
    tags: ['comments', 'accept'],
    async run(t) {
        const page = await t.side('reader', '')
        await demoReady(page)
        t.step('a comment on "Try editing", two replies (in its card)')
        await dragOver(page, page.locator('.ezco-mde-body p', { hasText: 'Try editing' }).first(), 'Try', 'content')
        const s = `Thread ${rnd()}`
        await commentWithKey(page, s)
        const id = await idOf(page, s)
        await clickOn(page, (await tagOf(page, s)).tag)
        await t.within(page, async () => (await cardsOf(page)).length === 1, 3000, 'the card')
        await replyHere(page, `First reply ${rnd()}`)
        await replyHere(page, `Second reply ${rnd()}`)
        await page.keyboard.press('Escape')
        await page.keyboard.press('Escape')
        await showPanel(page)
        await panelCard(page, id).scrollIntoViewIfNeeded()
        await page.mouse.move(5, 5)
        const rest = await t.within(page, () => threadIn(page, id), 3000, 'the card')
        t.log('rest', JSON.stringify(rest))
        t.eq(rest?.replies, 0, 'replies hidden at rest')
        t.eq(rest?.summary, '2 replies', 'their count')
        t.eq(rest?.field, false, 'no reply field at rest')
        await t.shot(page, 'rest')
        t.step('the card clicked (its comment’s text): the replies')
        await clickOn(page, panelCard(page, id).locator('.ezco-mde-comment-author').first())
        await t.within(page, async () => (await threadIn(page, id))?.replies === 2, 3000, 'both replies')
        await t.shot(page, 'open')
        t.step('neighbour: a click elsewhere in the note: the count again')
        await clickOn(page, page.locator('.ezco-mde-body h2', { hasText: 'Features' }).first())
        await t.within(page, async () => (await threadIn(page, id))?.replies === 0, 3000, 'the replies behind their count')
        t.step('neighbour: ⌥↓ steps to the thread: the replies')
        let stepped = false
        for (let i = 0; i < 4 && !stepped; i++) {
            await page.keyboard.press('Alt+ArrowDown')
            await frames(page)
            stepped = await page.evaluate((cid) => window.editor.storage.comments.active() === cid, id)
        }
        t.expect(stepped, '⌥↓ reaches the thread')
        await t.within(page, async () => (await threadIn(page, id))?.replies === 2, 3000, 'both replies after ⌥↓')
        await page.keyboard.press('Escape')
        await t.within(page, async () => (await threadIn(page, id))?.replies === 0, 3000, 'hidden after Escape')
        t.step('neighbour: the card reached by Tab: the replies')
        await panelCard(page, id).focus()
        await t.within(page, async () => (await threadIn(page, id))?.replies === 2, 3000, 'both replies on focus')
        await t.shot(page, 'focused')
    },
})

// --- Item 7c: the reply field stays itself ------------------------------------

scenarios.push({
    name: 'comments-3-acc-7c-field-panel',
    tags: ['comments', 'accept'],
    async run(t) {
        const page = await t.side('reader', '')
        const { id } = await demoComment(page)
        await showPanel(page)
        await clickOn(page, panelCard(page, id).locator('.ezco-mde-comment-author').first())
        await activeIs(page, id)
        await page.mouse.move(5, 5)
        await still(page, '.ezco-mde-comment-margin')
        const scope = '.ezco-mde-comment-margin:not(.is-floating) .ezco-mde-comment-card'
        const before = await fieldOf(page, scope)
        t.log('before', JSON.stringify(before))
        await t.shot(page, 'before')
        t.step('the panel card’s Reply… clicked')
        await clickOn(page, panelCard(page, id).locator('.ezco-mde-comment-reply-field').first())
        await t.within(page, async () => (await fieldOf(page, scope))?.focused, 3000, 'the field takes the caret')
        await still(page, '.ezco-mde-comment-margin')
        const after = await fieldOf(page, scope)
        t.log('after', JSON.stringify(after))
        t.expect(after.avatar?.visible && Math.abs(after.avatar.left - before.avatar.left) <= 1 && Math.abs(after.avatar.top - before.avatar.top) <= 1, `the avatar stays (${JSON.stringify([before.avatar, after.avatar])})`)
        t.expect(Math.abs(after.field.left - before.field.left) <= 1 && Math.abs(after.field.width - before.field.width) <= 1 && Math.abs(after.field.top - before.field.top) <= 1, `the field stays (${JSON.stringify([before.field, after.field])})`)
        t.expect(after.field.height <= before.field.height + 16, `grows a little at most (${before.field.height} → ${after.field.height})`)
        t.expect(after.submit && after.submit.screenBottom <= after.frameBottom, `the Reply button in sight, inside the window (${after.submit?.screenBottom} ≤ ${after.frameBottom})`)
        await t.shot(page, 'pressed')
        t.step('neighbour: three lines typed (Shift+Enter): the field grows, the avatar stays')
        await typeKeys(page, 'one')
        await page.keyboard.press('Shift+Enter')
        await typeKeys(page, 'two')
        await page.keyboard.press('Shift+Enter')
        await typeKeys(page, 'three')
        await drawn(page)
        const grown = await fieldOf(page, scope)
        t.log('grown', JSON.stringify(grown))
        t.expect(grown.field.height > after.field.height && Math.abs(grown.avatar.top - before.avatar.top) <= 1 && Math.abs(grown.field.left - before.field.left) <= 1, `grows downward, in place (${JSON.stringify(grown)})`)
        await t.shot(page, 'grown')
        t.step('neighbour: Escape, then pressed again: the draft back')
        await page.keyboard.press('Escape')
        await frames(page)
        await clickOn(page, panelCard(page, id).locator('.ezco-mde-comment-reply-field').first())
        await t.within(page, async () => (await fieldOf(page, scope))?.focused, 3000, 'the field again')
        const draft = await page.evaluate(() => document.activeElement?.closest('.ezco-mde-comment-reply')?.textContent ?? '')
        t.expect(/one.*two.*three/s.test(draft), `the draft kept (${JSON.stringify(draft)})`)
    },
})

// --- Item 7d: relative times --------------------------------------------------

scenarios.push({
    name: 'comments-3-acc-7d-times',
    tags: ['comments', 'accept'],
    async run(t) {
        const context = await t.newContext()
        // The page's clock is Playwright's, moved forward by the scenario:
        // the one way to see a comment an hour, a day, a week old.
        await context.clock.install({ time: new Date() })
        const page = await t.openIn(context, '', 'reader')
        await demoReady(page)
        await dragOver(page, page.locator('.ezco-mde-body p', { hasText: 'Try editing' }).first(), 'editing', 'editing')
        const s = `Times ${rnd()}`
        await commentWithKey(page, s)
        const id = await idOf(page, s)
        const timeOf = () => page.evaluate((cid) => {
            const m = document.querySelector(`.ezco-mde-comment-card .ezco-mde-comment-message[data-comment="${CSS.escape(cid)}"] > .ezco-mde-comment-bubble`)
            const time = m?.querySelector('.ezco-mde-comment-time')
            const who = m?.querySelector('.ezco-mde-comment-author')
            return time ? { text: time.textContent.trim(), title: time.title, color: getComputedStyle(time).color, who: getComputedStyle(who).color } : null
        }, id)
        await clickOn(page, (await tagOf(page, s)).tag)
        await t.within(page, async () => (await cardsOf(page)).length === 1, 3000, 'the card')
        const now = await timeOf()
        t.log('now', JSON.stringify(now))
        t.eq(now?.text, 'now', 'just posted')
        t.expect((await distance(page, now.color)) < (await distance(page, now.who)) * 0.8, `quieter than the name (${now.color} vs ${now.who})`)
        const seen = {}
        for (const [label, ff, want] of [['1h', 3_630_000, /^1h$/], ['1d', 23 * 3_600_000, /^1d$/], ['1w', 6 * 86_400_000, /^1w$/]]) {
            await page.clock.fastForward(ff)
            const x = await t.within(page, async () => {
                const v = await timeOf()
                return v && want.test(v.text) ? v : null
            }, 5000, `the time to read ${label} in place`)
            seen[label] = x?.text ?? (await timeOf())?.text
        }
        t.log('seen', JSON.stringify(seen))
        await t.shot(page, 'one-week')
        t.step('neighbour: the panel’s card says the same')
        await page.keyboard.press('Escape')
        await showPanel(page)
        const inPanel = await page.evaluate((cid) => document.querySelector(`.ezco-mde-comment-margin:not(.is-floating) .ezco-mde-comment-card[data-comment="${CSS.escape(cid)}"] .ezco-mde-comment-time`)?.textContent?.trim(), id)
        t.eq(inPanel, '1w', 'the panel says 1w')
        await t.shot(page, 'panel')
    },
})

// --- Item 7e: React in the reactions row --------------------------------------

scenarios.push({
    name: 'comments-3-acc-7e-react',
    tags: ['comments', 'accept'],
    async run(t) {
        const page = await t.side('reader', '')
        const { id, tag } = await demoComment(page)
        await clickOn(page, tag)
        await t.within(page, async () => (await cardsOf(page)).length === 1, 3000, 'the card')
        const bubble = page.locator(`.ezco-mde-comment-message[data-comment="${id.replace(/"/g, '\\"')}"] > .ezco-mde-comment-bubble`).first()
        const react = bubble.locator('.ezco-mde-comment-reactions .is-react').first()
        const look = () => react.evaluate((b) => ({ opacity: Number(getComputedStyle(b).opacity), visibility: getComputedStyle(b).visibility, inRow: !!b.closest('.ezco-mde-comment-reactions'), last: b === b.parentElement.lastElementChild, row: [...b.parentElement.children].map((x) => x.textContent.trim() || x.className) }))
        await page.mouse.move(5, 5)
        await still(page, '.ezco-mde-comment-card')
        t.expect((await react.count()) > 0, 'React in the reactions row')
        const rest = await look()
        t.log('rest', JSON.stringify(rest))
        t.expect(rest.opacity === 0 || rest.visibility === 'hidden', 'hidden at rest')
        t.step('the comment pointed at: React shows')
        await hoverCentre(page, bubble)
        await t.within(page, async () => (await look()).opacity === 1, 3000, 'React shown on hover')
        await t.shot(page, 'hover')
        t.step('neighbour: a reaction given through it; React stays at the row’s end')
        await clickOn(page, react)
        await t.within(page, () => page.evaluate(() => !!document.querySelector('.ezco-mde-reactions')), 3000, 'the reactions')
        await clickOn(page, page.locator('.ezco-mde-reactions .ezco-mde-emoji-cell').first())
        await t.within(page, () => page.evaluate((cid) => (window.editor.storage.comments.comments().find((c) => c.id === cid)?.reactions ?? []).length > 0, id), 5000, 'a reaction')
        await hoverCentre(page, bubble)
        await t.within(page, async () => (await look()).opacity === 1, 3000, 'React shown')
        const withOne = await look()
        t.log('with a reaction', JSON.stringify(withOne))
        t.expect(withOne.inRow && withOne.last && withOne.row.length >= 2, `React at the row’s end, after the reaction (${JSON.stringify(withOne.row)})`)
        await t.shot(page, 'with-reaction')
        t.step('neighbour: the pointer away: React hides, the reaction stays')
        await page.mouse.move(5, 5)
        await t.within(page, async () => (await look()).opacity === 0, 3000, 'React hidden again')
        t.step('neighbour: React reached by Tab shows')
        await bubble.locator('.ezco-mde-comment-reactions button').first().focus()
        let reached = false
        for (let i = 0; i < 6 && !reached; i++) {
            reached = await react.evaluate((b) => document.activeElement === b)
            if (!reached) await page.keyboard.press('Tab')
        }
        t.expect(reached, 'Tab reaches React')
        await t.within(page, async () => (await look()).opacity === 1, 3000, 'React shown on focus')
        await t.shot(page, 'focus')
    },
})

export { scenarios }
