// SPDX-License-Identifier: AGPL-3.0-only
// ==============================================================================
// Stream `comments-2` (mission 4): the maintainer's follow-up on the comments
// landing
// ==============================================================================
//
// The stream's one matrix (docs/agent-2026-10-26/m4-comments-2.md). Each
// scenario was run before the change (the reproduction: its new
// expectations failing, its shots the "before") and after (green).
//
// - `cm2-1-thread-<width>`: the demo's thread opened from its tag. One
//   affordance per act: no foot row under each message, React once per
//   message (by its byline), Reply once (the thread's field at the foot;
//   ↩ by a reply's byline for a nested one), the menu without either. A
//   reaction, a nested reply (its composer right under the reply it
//   answers, saying so) and a reply to the thread, posted and drawn.
// - `cm2-2-resolve-by-menu`: no Resolve button on the card; the menu's
//   Resolve and Reopen (and a ✅ reaction) still settle it.
// - `cm2-3-panel-without-head`: ⌘⇧M shows the cards with no head; its
//   switches are settings (`comments.anchored`, `comments.showResolved`),
//   which the panel follows.
// - `cm2-4-narrow-<width>`: at narrow widths ⌘⇧M puts the panel beside
//   the note (never over it, nothing sliding, no handle); under the
//   least room, no panel: the card under the tag. A thread opened by
//   ⌥↓ never brings the panel out.
// - `cm2-5-in-view-full-strength`: two comments far apart, the panel
//   out; the card whose words are in view at full opacity, the other
//   quiet; scrolled, the two swap; nothing added or removed in the panel
//   while scrolling.

import { waitFor, drawn, frames, clickOn, stateOf, typeKeys, idle, sharedPair, sentence, runCommand, ready } from './lib.mjs'
import { selectWord, commentWithKey, tagOf, tagsOf, cardsOf, demoComment, layoutOf, stillLayout, trimmedWord } from './accept-comments.scenario.mjs'

// ------------------------------------------------------------------------------
// Reading the open card
// ------------------------------------------------------------------------------

/** The open card's messages, in order: id, depth, author, the React and
 *  Reply controls in its own byline, and whether a foot row remains. */
const messagesOf = (page) =>
    page.evaluate(() => {
        const card = [...document.querySelectorAll('.ezco-mde-comment-card')].find((c) => !c.hidden && c.getBoundingClientRect().height > 0)
        if (!card) return null
        return [...card.querySelectorAll('.ezco-mde-comment-message:not(.is-composer)')].map((m) => {
            let depth = 0
            for (let p = m.parentElement?.closest('.ezco-mde-comment-message'); p; p = p.parentElement?.closest('.ezco-mde-comment-message')) depth++
            const own = (sel) => [...m.querySelectorAll(sel)].filter((x) => x.closest('.ezco-mde-comment-message') === m)
            return {
                id: m.dataset.comment,
                depth,
                author: own('.ezco-mde-comment-author')[0]?.textContent ?? '',
                text: own('.ezco-mde-comment-content')[0]?.textContent ?? '',
                react: own('.is-react').length,
                reply: own('.is-reply').length,
                footRows: own('.ezco-mde-comment-foot-row').length,
                pills: own('.is-replies').length,
                chips: own('.ezco-mde-comment-reaction').map((c) => c.textContent),
            }
        })
    })

/** What the open card shows besides its messages. */
const cardChrome = (page) =>
    page.evaluate(() => {
        const card = [...document.querySelectorAll('.ezco-mde-comment-card')].find((c) => !c.hidden && c.getBoundingClientRect().height > 0)
        if (!card) return null
        return {
            fields: card.querySelectorAll('.ezco-mde-comment-reply-field').length,
            frames: card.querySelectorAll('.ezco-mde-comment-thread-frame').length,
            buttons: [...card.querySelectorAll('button')].filter((b) => !b.closest('.ezco-mde-context-menu')).map((b) => b.textContent.trim()).filter(Boolean),
        }
    })

/** The labels in the comment menu open now, and whether it holds a grid of reactions. */
const menuOf = (page) =>
    page.evaluate(() => {
        const menu = document.querySelector('.ezco-mde-comment-menu')
        if (!menu) return null
        return {
            items: [...menu.querySelectorAll('[role^="menuitem"]')].map((b) => b.textContent.trim()),
            grid: !!menu.querySelector('.ezco-mde-reaction-grid'),
        }
    })

/** Until the note stands still for the open card: a tag's press scrolls
 *  the note smoothly to bring its card into the frame (about 600 ms in
 *  Firefox, `state().comments.scrolling`), and a control pressed while it
 *  slides is missed (Reopen was never in the menu: the press landed on the
 *  note under it). */
const cardStill = (page) => waitFor(page, async () => (await stateOf(page))?.comments?.scrolling === false, 3000, 'the note to stop scrolling for the card')

/** The message `id`'s own control `selector` (in its byline), a locator. */
const ownControl = (page, id, selector) =>
    page.locator(`.ezco-mde-comment-message[data-comment="${id.replace(/"/g, '\\"')}"]`).first().locator(`:scope > .ezco-mde-comment-bubble ${selector}`).first()

/** The composer standing now: where it stands (the message whose thread
 *  holds it, or the card's foot), and what says whom it answers (since m5
 *  comments-3 nothing does: the reply field is written in where it
 *  stands, `.ezco-mde-comment-reply`, nested in a reply's thread). */
const composerOf = (page) =>
    page.evaluate(() => {
        const box = document.activeElement?.closest('.ezco-mde-comment-reply')
        if (!box) return null
        const holder = box.parentElement?.closest('.ezco-mde-comment-message')
        return { under: holder?.dataset.comment ?? null, atFoot: !box.classList.contains('is-nested'), to: box.closest('.ezco-mde-comment-card')?.querySelector('.ezco-mde-comment-reply-to')?.textContent ?? '' }
    })

const comment = (page, id) => page.evaluate((cid) => {
    const find = (list) => {
        for (const c of list) {
            if (c.id === cid) return c
            const r = find(c.replies)
            if (r) return r
        }
        return null
    }
    const c = find(window.editor.storage.comments.comments())
    return c && { resolved: c.resolved, replies: c.replies.map((r) => ({ id: r.id, body: r.body, replies: r.replies.length })), reactions: c.reactions.map((r) => r.emoji) }
}, id)

/** The demo's thread open from its tag, standing still. */
async function openDemoThread(page) {
    const { id, tag } = await demoComment(page)
    await clickOn(page, tag)
    await waitFor(page, async () => (await cardsOf(page)).length === 1, 3000, 'the card')
    await stillLayout(page, id)
    return id
}

// ------------------------------------------------------------------------------
// Item 1: the thread's foot
// ------------------------------------------------------------------------------

const scenarios = []

for (const width of [1400, 1000]) {
    scenarios.push({
        name: `cm2-1-thread-${width}`,
        tags: ['comments', 'accept'],
        async run(t) {
            const page = await t.side('reader', '')
            if (width !== 1400) await page.setViewportSize({ width, height: 900 })
            const id = await openDemoThread(page)
            await t.shot(page, 'open')
            t.step('one affordance per act')
            const msgs = await messagesOf(page)
            t.expect(msgs && msgs.length >= 2, `the comment and its reply (${JSON.stringify(msgs)})`)
            const chrome = await cardChrome(page)
            t.eq(msgs.map((m) => m.footRows + m.pills), msgs.map(() => 0), 'no foot row nor reply pill under any message')
            t.eq(msgs.map((m) => m.react), msgs.map(() => 1), 'React once per message, by its byline')
            t.eq(msgs.map((m) => m.reply), msgs.map((m) => (m.depth ? 1 : 0)), 'a reply’s own Reply by its byline; the comment’s is the field at the foot')
            t.eq(chrome.fields, 1, 'one Reply… field, at the thread’s foot')
            t.eq(chrome.frames, 0, 'no frame around the replies')
            t.step('the menu holds neither reactions nor Reply')
            await clickOn(page, ownControl(page, id, '.ezco-mde-comment-menu-button'))
            const menu = await t.within(page, () => menuOf(page), 3000, 'the comment’s menu')
            t.expect(menu && !menu.grid, `no reactions in the menu (${JSON.stringify(menu)})`)
            // (m5 comments-3: Reply and React are in the comment's menu again.)
            t.expect(menu && menu.items.includes('Reply') && menu.items.includes('React'), `Reply and React in the menu (${JSON.stringify(menu?.items)})`)
            await t.shot(page, 'menu')
            await page.keyboard.press('Escape')
            await t.within(page, async () => !(await menuOf(page)), 3000, 'the menu closed')
            const reply = msgs.find((m) => m.depth === 1)
            t.step('React 🎉 on the reply, by its byline')
            await clickOn(page, ownControl(page, reply.id, '.is-react'))
            await clickOn(page, page.locator('.ezco-mde-emoji-cell[title="React 🎉"]').first())
            await t.within(page, async () => (await messagesOf(page))?.find((m) => m.id === reply.id)?.chips.some((c) => c.includes('🎉')), 5000, 'the 🎉 under the reply')
            t.expect((await cardsOf(page)).length === 1, 'the card still open')
            await t.shot(page, 'reacted')
            t.step('↩ on the reply: its composer right under it, saying whom it answers')
            await clickOn(page, ownControl(page, reply.id, '.is-reply'))
            const nested = await t.within(page, () => composerOf(page), 3000, 'the nested composer focused')
            t.eq(nested?.under, reply.id, 'the composer in the reply’s own thread')
            t.eq(nested?.to, '', 'no “Reply to @…” (m5 comments-3: where it stands says it)')
            const deep = `Nested ${Math.random().toString(36).slice(2, 7)}`
            await typeKeys(page, deep)
            await t.shot(page, 'nested-composing')
            await page.keyboard.press('Control+Enter')
            await t.within(page, async () => (await comment(page, reply.id))?.replies.some((r) => r.body.includes(deep)), 10_000, 'the nested reply written under the reply')
            await t.within(page, async () => (await messagesOf(page))?.some((m) => m.depth === 2 && m.text.includes(deep)), 5000, 'drawn nested under it')
            await t.shot(page, 'nested-posted')
            t.step('the foot’s field: a reply to the thread, at its end')
            await clickOn(page, page.locator('.ezco-mde-comment-reply-field').first())
            const foot = await t.within(page, () => composerOf(page), 3000, 'the thread’s composer focused')
            t.expect(foot?.atFoot, `the composer at the thread’s foot (${JSON.stringify(foot)})`)
            t.eq(foot?.to, '', 'no “Reply to @…” (m5 comments-3)')
            const top = `Thread ${Math.random().toString(36).slice(2, 7)}`
            await typeKeys(page, top)
            await t.shot(page, 'thread-composing')
            await page.keyboard.press('Control+Enter')
            await t.within(page, async () => (await comment(page, id))?.replies.some((r) => r.body.includes(top)), 10_000, 'the reply written under the comment')
            await t.within(page, async () => {
                const all = (await messagesOf(page)) ?? []
                const ones = all.filter((m) => m.depth === 1)
                return ones.at(-1)?.text.includes(top)
            }, 5000, 'drawn last among the comment’s replies')
            await t.shot(page, 'thread-posted')
            await idle(page)
            t.step('⌘⇧M: the panel at this width, no head, beside the note')
            await page.keyboard.press('Escape')
            await t.within(page, async () => (await cardsOf(page)).length === 0, 3000, 'Escape closes the card')
            await page.keyboard.press('Control+Shift+KeyM')
            await t.within(page, async () => (await panelOf(page)).cards > 0, 5000, 'the panel’s cards')
            const p = await panelOf(page)
            t.expect(!p.head && !p.overlay && p.left >= p.textRight - 2, `the panel beside the text, no head (${JSON.stringify(p)})`)
            const shown = await stillLayout(page, id)
            // The note re-wraps beside the panel: the words read before
            // are still in the frame (it once jumped into a code block).
            t.expect(shown.under && shown.under.top > 0 && shown.under.bottom < 900, `the commented words still in view after ⌘⇧M (${JSON.stringify(shown.under)})`)
            await t.shot(page, 'panel')
        },
    })
}

// ------------------------------------------------------------------------------
// Item 2: no Resolve button
// ------------------------------------------------------------------------------

scenarios.push({
    name: 'cm2-2-resolve-by-menu',
    tags: ['comments', 'accept'],
    async run(t) {
        const page = await t.side('reader', '')
        const id = await openDemoThread(page)
        t.step('no Resolve button on the card')
        const chrome = await cardChrome(page)
        t.expect(!chrome.buttons.some((b) => /^(Resolve|Reopen)$/.test(b)), `no Resolve on the card (${JSON.stringify(chrome.buttons)})`)
        t.eq(await page.evaluate(() => document.querySelectorAll('.ezco-mde-comment-card .ezco-mde-comment-action.is-text').length), 0, 'no ezco-mde-comment-action text button')
        await t.shot(page, 'no-resolve')
        t.step('the menu’s Resolve settles it')
        await clickOn(page, ownControl(page, id, '.ezco-mde-comment-menu-button'))
        await t.within(page, async () => (await menuOf(page))?.items.includes('Resolve'), 3000, 'Resolve in the menu')
        await clickOn(page, page.locator('.ezco-mde-comment-menu [role^="menuitem"]', { hasText: 'Resolve' }).first())
        await t.within(page, async () => (await comment(page, id))?.resolved, 5000, 'resolved')
        await t.within(page, async () => (await tagsOf(page)).some((x) => x.ids.includes(id) && /is-resolved/.test(x.cls)), 5000, 'the tag faded as resolved')
        await t.shot(page, 'resolved')
        t.step('the menu’s Reopen opens it again')
        const { tag } = await tagOf(page, 'Even to tools')
        if (!(await cardsOf(page)).length) await clickOn(page, tag)
        await t.within(page, async () => (await cardsOf(page)).length === 1, 3000, 'the card again')
        await cardStill(page)
        await clickOn(page, ownControl(page, id, '.ezco-mde-comment-menu-button'))
        await t.within(page, async () => (await menuOf(page))?.items.includes('Reopen'), 3000, 'Reopen in the menu')
        t.log('the menu', JSON.stringify(await menuOf(page)), JSON.stringify(await comment(page, id)), await page.evaluate(() => document.activeElement?.className))
        await clickOn(page, page.locator('.ezco-mde-comment-menu [role^="menuitem"]', { hasText: 'Reopen' }).first())
        await t.within(page, async () => (await comment(page, id))?.resolved === false, 5000, 'open again')
        t.step('a ✅ reaction resolves it too (the same mark)')
        if (!(await cardsOf(page)).length) await clickOn(page, (await tagOf(page, 'Even to tools')).tag)
        await t.within(page, async () => (await cardsOf(page)).length === 1, 3000, 'the card again')
        await cardStill(page)
        await clickOn(page, ownControl(page, id, '.is-react'))
        await waitFor(page, () => page.evaluate(() => !!document.querySelector('.ezco-mde-reaction-grid, .ezco-mde-emoji-picker')), 3000, 'the reactions')
        // (✅ is found by its name in the whole grid: "+" then typed.)
        await page.evaluate(() => window.editor.commands.reactToComment(window.editor.storage.comments.active(), '✅'))
        await t.within(page, async () => (await comment(page, id))?.resolved, 5000, '✅ resolves')
        await page.evaluate(() => window.editor.commands.reactToComment(window.editor.storage.comments.active() ?? '', '✅'))
    },
})

// ------------------------------------------------------------------------------
// Item 3: the panel without its head
// ------------------------------------------------------------------------------

/** The panel's cards beside the note (not over it), and whether a head shows. */
const panelOf = (page) =>
    page.evaluate(() => {
        const margin = document.querySelector('.ezco-mde-comment-margin')
        const r = margin?.getBoundingClientRect()
        const text = document.querySelector('.ezco-mde-body > p')?.getBoundingClientRect()
        return {
            shown: !!margin && !margin.hidden && !margin.classList.contains('is-floating') && (r?.width ?? 0) > 0,
            panel: !!margin?.classList.contains('is-panel'),
            head: !!document.querySelector('.ezco-mde-comment-margin-head'),
            overlay: !!document.querySelector('.ezco-mde-comment-overlay-frame, .ezco-mde-comment-overlay-handle, .ezco-mde-comment-margin.is-overlay'),
            left: r?.left ?? 0,
            textRight: text?.right ?? 0,
            cards: [...(margin?.querySelectorAll('.ezco-mde-comment-card') ?? [])].filter((c) => !c.hidden && c.getBoundingClientRect().height > 0).length,
        }
    })

scenarios.push({
    name: 'cm2-3-panel-without-head',
    tags: ['comments', 'accept'],
    async run(t) {
        const page = await t.side('reader', '')
        await demoComment(page)
        await clickOn(page, page.locator('.ezco-mde-body p').filter({ hasText: 'Try editing' }).first())
        t.step('⌘⇧M: the cards, no head')
        await page.keyboard.press('Control+Shift+KeyM')
        await t.within(page, async () => (await panelOf(page)).cards > 0, 5000, 'the panel’s cards')
        const p = await panelOf(page)
        t.expect(!p.head, 'no head over the panel (no title, no chevron)')
        await t.shot(page, 'panel')
        t.step('its switches are settings the panel follows: comments.anchored')
        t.expect(!p.panel, 'anchored by default (a column, not a list)')
        await page.evaluate(() => window.editor.storage.settings.set('comments.anchored', false))
        await t.within(page, async () => (await panelOf(page)).panel, 5000, 'a list of its own once comments.anchored is off')
        await page.evaluate(() => window.editor.storage.settings.unset('comments.anchored'))
        await t.within(page, async () => !(await panelOf(page)).panel, 5000, 'anchored again')
        t.step('comments.showResolved')
        const id = await page.evaluate(() => window.editor.storage.comments.comments()[0].id)
        await page.evaluate((cid) => window.editor.commands.resolveComment(cid), id)
        await page.evaluate(() => window.editor.commands.focusComment(null))
        await t.within(page, async () => (await panelOf(page)).cards === 0, 5000, 'a resolved comment leaves the panel')
        await page.evaluate(() => window.editor.storage.settings.set('comments.showResolved', true))
        await t.within(page, async () => (await panelOf(page)).cards === 1, 5000, 'shown again with comments.showResolved')
        await page.evaluate(() => window.editor.storage.settings.unset('comments.showResolved'))
        await page.evaluate((cid) => window.editor.commands.reopenComment(cid), id)
        t.step('⌘⇧M again puts it away')
        await page.keyboard.press('Control+Shift+KeyM')
        await t.within(page, async () => !(await panelOf(page)).shown, 5000, 'the panel put away')
    },
})

// ------------------------------------------------------------------------------
// Item 4: no sliding panel
// ------------------------------------------------------------------------------

for (const width of [800, 600]) {
    scenarios.push({
        name: `cm2-4-narrow-${width}`,
        tags: ['comments', 'accept'],
        async run(t) {
            const page = await t.side('reader', '')
            await page.setViewportSize({ width, height: 900 })
            const { id } = await demoComment(page)
            t.step('a thread opened by ⌥↓ brings no panel out')
            await clickOn(page, page.locator('.ezco-mde-body p').filter({ hasText: 'Try editing' }).first())
            await page.keyboard.press('Control+Home')
            await drawn(page)
            await page.keyboard.press('Alt+ArrowDown')
            await t.within(page, async () => (await stateOf(page))?.comments?.active === id, 3000, '⌥↓ opens the thread')
            let p = await panelOf(page)
            t.expect(!p.shown && !p.overlay, `no panel out by itself (${JSON.stringify(p)})`)
            await page.keyboard.press('Escape')
            await t.within(page, async () => (await cardsOf(page)).length === 0, 3000, 'closed')
            t.step('⌘⇧M')
            await page.keyboard.press('Control+Shift+KeyM')
            await t.settled([page])
            await frames(page)
            p = await panelOf(page)
            // (The words brought into view, as a reader going to them: the
            // panel's card is level with them.)
            await page.evaluate(() => document.querySelector('.ezco-mde-comment-tag')?.scrollIntoView({ block: 'center' }))
            await stillLayout(page, id)
            await t.shot(page, 'panel-asked')
            t.expect(!p.overlay, `nothing over the note’s edge, no handle (${JSON.stringify(p)})`)
            if (p.shown) t.expect(p.left >= p.textRight - 2, `the panel beside the text, not over it (${p.left} vs ${p.textRight})`)
            else {
                t.step('no room for a panel: the card under its tag')
                await clickOn(page, (await tagOf(page, 'Even to tools')).tag)
                const open = await stillLayout(page, id)
                const card = open.cards[0]
                t.expect(!!card && card.top >= open.under.bottom - 1, `the card under the words (${JSON.stringify(card)})`)
                await t.shot(page, 'card')
            }
            if (width === 800) t.expect(p.shown, 'at 800 wide the panel stands beside the note')
            t.step('the pointer leaving: nothing moves')
            // (Once the note stands still: ⌘⇧M may scroll it to its text.
            // Compared in the note's frame: the cards and the panel against
            // the words, which a slide or a rest at the edge would move.)
            const place = (l) => JSON.stringify({ cards: l.cards.map((c) => [Math.round(c.left), Math.round(c.top - (l.under?.top ?? 0))]), panel: l.panel.map((r) => [Math.round(r.left), Math.round(r.width)]) })
            const before = place(await stillLayout(page, id))
            await page.mouse.move(5, 5)
            await frames(page)
            await frames(page)
            t.eq(place(await stillLayout(page, id)), before, 'the same layout after the pointer left')
        },
    })
}

// ------------------------------------------------------------------------------
// Item 5: the card whose words are in view at full strength
// ------------------------------------------------------------------------------

/** Each panel card's computed opacity, by comment, and whether its words are in the frame. */
const strengthOf = (page) =>
    page.evaluate(() => {
        const scroller = (() => {
            for (let el = window.editor.view.dom.parentElement; el; el = el.parentElement) {
                const s = getComputedStyle(el).overflowY
                if ((s === 'auto' || s === 'scroll') && el.scrollHeight > el.clientHeight) return el
            }
            return null
        })()
        const frame = scroller ? scroller.getBoundingClientRect() : { top: 0, bottom: innerHeight }
        const out = {}
        for (const c of window.editor.storage.comments.comments()) {
            const card = document.querySelector(`.ezco-mde-comment-margin .ezco-mde-comment-card[data-comment="${CSS.escape(c.id)}"]`)
            if (!card || !c.target.range) continue
            const top = window.editor.view.coordsAtPos(c.target.range.from).top
            const bottom = window.editor.view.coordsAtPos(c.target.range.to).bottom
            out[c.id] = { opacity: Number(getComputedStyle(card).opacity), inView: bottom > frame.top && top < frame.bottom }
        }
        return out
    })

scenarios.push({
    name: 'cm2-5-in-view-full-strength',
    tags: ['comments', 'accept'],
    async run(t) {
        const page = await t.side('reader', '')
        await demoComment(page)
        t.step('a second comment, near the note’s top')
        await page.evaluate(() => window.scrollTo(0, 0))
        await selectWord(page, 'Features')
        await commentWithKey(page, trimmedWord(`Top ${Math.random().toString(36).slice(2, 7)}`))
        await waitFor(page, () => page.evaluate(() => window.editor.storage.comments.comments().filter((c) => c.target.range).length >= 2), 10_000, 'two comments')
        t.step('⌘⇧M, at the top: the top comment’s card full, the other quiet')
        await page.keyboard.press('Control+Shift+KeyM')
        await t.within(page, async () => (await panelOf(page)).cards >= 2, 5000, 'both cards in the panel')
        await t.settled([page])
        await frames(page)
        const check = async (label) => {
            const s = await t.within(page, async () => {
                const now = await strengthOf(page)
                const all = Object.values(now)
                return all.length >= 2 && all.some((x) => x.inView) && all.some((x) => !x.inView) && all.every((x) => (x.inView ? x.opacity === 1 : x.opacity < 1)) ? now : null
            }, 3000, `${label}: in view at full opacity, the other quiet`)
            t.log(label, JSON.stringify(s ?? (await strengthOf(page))))
        }
        await check('at the top')
        await t.shot(page, 'top')
        t.step('scrolled to the demo’s comment: the two swap, nothing added or removed')
        await page.evaluate(() => window.editor.storage.testing.watchChrome())
        // (The note is long: the wheel a few times, as a person starts,
        // then the rest of the way at once; scroll events either way.)
        for (let i = 0; i < 3; i++) {
            await page.mouse.move(600, 400)
            await page.mouse.wheel(0, 400)
            await frames(page)
        }
        await page.evaluate(() => [...document.querySelectorAll('.ezco-mde-comment-tag')].find((x) => x.dataset.comments.includes('alice'))?.scrollIntoView({ block: 'center' }))
        await t.settled([page])
        await frames(page)
        await check('scrolled down')
        const m = await page.evaluate(() => window.editor.storage.testing.chromeMutations().comments)
        t.expect(m.added === 0 && m.removed === 0 && !m.rootReplaced, `no element of the panel added or removed while scrolling (${JSON.stringify(m)})`)
        await t.shot(page, 'scrolled')
    },
})

// ------------------------------------------------------------------------------
// Critic cases (m4 comments-2)
// ------------------------------------------------------------------------------

// Item 1 by keyboard alone: a reply's replies are folded behind "N
// replies"; Enter on it must leave the focus in the card (on what it
// opened), so the next Tab reaches the nested reply. The card is drawn
// again on the press (`render`, `replaceChildren`) and the focus falls to
// the page's body.
scenarios.push({
    name: 'cm2-critic-nested-by-keyboard',
    tags: ['comments', 'accept'],
    async run(t) {
        const page = await t.side('reader', '')
        const { id } = await demoComment(page)
        t.step('a reply to theo’s reply (the data, by command: the case is the reading)')
        const reply = await page.evaluate((cid) => window.editor.storage.comments.comments().find((c) => c.id === cid).replies[0].id, id)
        await page.evaluate((rid) => window.editor.commands.replyToComment(rid, 'Deep reply'), reply)
        await idle(page)
        await openDemoThread(page)
        t.step('into the card, Tab to "1 reply", Enter')
        await clickOn(page, page.locator('.ezco-mde-comment-card:not([hidden]) .ezco-mde-comment-author').first())
        let reached = false
        for (let i = 0; i < 20 && !reached; i++) {
            await page.keyboard.press('Tab')
            reached = await page.evaluate(() => !!document.activeElement?.matches('.ezco-mde-comment-replies-toggle'))
        }
        t.expect(reached, 'Tab reaches the "1 reply" toggle')
        await page.keyboard.press('Enter')
        await t.within(page, () => page.evaluate(() => !!document.querySelector('.ezco-mde-comment-thread.is-nested')), 3000, 'the nested reply shown')
        await frames(page)
        const where = await page.evaluate(() => ({ inCard: !!document.activeElement?.closest('.ezco-mde-comment-card'), tag: document.activeElement?.tagName, label: document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent?.trim().slice(0, 30) }))
        t.expect(where.inCard, `the focus stays in the card after Enter on "1 reply" (${JSON.stringify(where)})`)
        t.step('Tab on: the nested reply’s Reply is reached next, not the card’s start')
        let tabs = 0
        let nestedReply = false
        for (; tabs < 6 && !nestedReply; tabs++) {
            await page.keyboard.press('Tab')
            nestedReply = await page.evaluate(() => !!document.activeElement?.closest('.ezco-mde-comment-thread.is-nested'))
        }
        t.expect(nestedReply, `a control of the nested reply within a few Tabs (${tabs})`)
    },
})

// Item 4, the reading-place keeper on a window resize with the panel out:
// the panel switching width (or on and off) re-wraps the note, and only
// ⌘⇧M keeps the place (`relayout`); a resize goes through `layout_`'s
// branch, which does not. Recorded open in SESSION.md by the builder.
scenarios.push({
    name: 'cm2-critic-resize-keeps-place',
    tags: ['comments', 'accept'],
    async run(t) {
        const page = await t.side('reader', '')
        await page.setViewportSize({ width: 1000, height: 900 })
        await demoComment(page)
        await page.keyboard.press('Control+Shift+KeyM')
        await t.within(page, async () => (await panelOf(page)).cards > 0, 5000, 'the panel')
        await t.settled([page])
        t.step('the paragraph under the first code block in the middle of the frame')
        const pos = await page.evaluate(() => {
            const block = document.querySelector('.ezco-mde-body .cm-editor')
            let n = block?.closest('.ezco-mde-body > *')
            let next = n?.nextElementSibling
            while (next && !(next.tagName === 'P' && next.textContent.trim().length > 10)) next = next.nextElementSibling
            if (!next) return null
            next.scrollIntoView({ block: 'center' })
            return window.editor.view.posAtDOM(next, 0)
        })
        t.expect(pos !== null, 'a paragraph under a code block')
        await frames(page)
        const topOf = () => page.evaluate((p) => Math.round(window.editor.view.coordsAtPos(p).top), pos)
        for (const width of [1400, 800, 1000]) {
            const before = await topOf()
            await page.setViewportSize({ width, height: 900 })
            await t.settled([page])
            await frames(page)
            await frames(page)
            const after = await topOf()
            t.expect(Math.abs(after - before) < 80, `resized to ${width}: the paragraph stays where it was read (${before} -> ${after})`)
        }
    },
})


// ------------------------------------------------------------------------------
// Acceptance pass (m4 comments-2, 2026-11-04): the items verbatim, as the
// maintainer would try them, and at most three neighbours each
// ------------------------------------------------------------------------------
//
// Written by the acceptance pass without reading the stream's code: real
// keys and clicks; reads off the DOM and the test surface for assertions.


/** Every button-ish control in the open card whose label says Resolve. */
const resolveControls = (page, scope = '.ezco-mde-comment-card') =>
    page.evaluate((sel) => [...document.querySelectorAll(`${sel} button, ${sel} [role="button"], ${sel} .ezco-mde-comment-action`)]
        .filter((b) => !b.closest('.ezco-mde-comment-menu') && b.getBoundingClientRect().width > 0)
        .filter((b) => /resolve|reopen/i.test(`${b.textContent} ${b.getAttribute('aria-label') ?? ''} ${b.title ?? ''}`) || b.classList.contains('ezco-mde-comment-action'))
        .map((b) => `${b.className}: ${b.textContent.trim() || b.getAttribute('aria-label')}`), scope)

/** Opens the thread whose body holds `words` by its tag. */
async function openByTag(page, words) {
    const { id, tag } = await tagOf(page, words)
    await tag.scrollIntoViewIfNeeded()
    if (!(await cardsOf(page)).some((c) => c.id === id)) await clickOn(page, tag)
    await waitFor(page, async () => (await cardsOf(page)).length === 1, 3000, 'the card')
    await stillLayout(page, id)
    return id
}

/** Into the note (a click on a plain paragraph), so ⌘⇧M reaches the editor. */
async function intoNote(page) {
    // A paragraph already in view, so the click does not scroll the note.
    const i = await page.evaluate(() => [...document.querySelectorAll('.ezco-mde-body p')].findIndex((p) => {
        const r = p.getBoundingClientRect()
        return /\w+ \w+ \w+ \w+/.test(p.textContent) && !p.closest('.ezco-mde-comment-card, [contenteditable="false"]') && r.top > 120 && r.bottom < innerHeight - 40
    }))
    await clickOn(page, page.locator('.ezco-mde-body p').nth(Math.max(i, 0)))
}

// --- Item 1 -------------------------------------------------------------------

scenarios.push({
    name: 'accept-c2-1-reply-react-nested',
    tags: ['comments', 'accept'],
    async run(t) {
        const page = await t.side('reader', '')
        const id = await openDemoThread(page)
        await t.shot(page, 'open')
        t.step('the card: React and Reply once each per message, no foot row, a distinct reply-to')
        const msgs = await messagesOf(page)
        t.log('messages', JSON.stringify(msgs))
        t.eq(msgs.map((m) => m.footRows), msgs.map(() => 0), 'no foot row under any message')
        t.expect(msgs.every((m) => m.react <= 1 && m.reply <= 1), 'no control doubled within a message')
        const dupes = await page.evaluate(() => {
            const card = [...document.querySelectorAll('.ezco-mde-comment-card')].find((c) => !c.hidden && c.getBoundingClientRect().height > 0)
            const labels = [...card.querySelectorAll('button')].filter((b) => b.getBoundingClientRect().width > 0).map((b) => (b.getAttribute('aria-label') ?? b.textContent).trim())
            return labels
        })
        t.log('visible buttons', JSON.stringify(dupes))
        t.step('reply to the thread from Reply…')
        await clickOn(page, page.locator('.ezco-mde-comment-card:not([hidden]) .ezco-mde-comment-reply-field').first())
        const foot = await t.within(page, () => composerOf(page), 3000, 'the composer focused')
        t.expect(foot && !foot.to, `no “Reply to @…”: the field stands under the thread it answers (m5 comments-3) (${JSON.stringify(foot)})`)
        const words = trimmedWord(sentence('Maintainer'))
        await typeKeys(page, words)
        await t.shot(page, 'composing')
        // The composer's own buttons within the note's frame (README: a card
        // never runs past the note's frame; what is more scrolls inside it).
        const fit = await page.evaluate(() => {
            const frame = document.querySelector('.mac-body').getBoundingClientRect()
            const box = document.activeElement.closest('.ezco-mde-comment-message.is-composer, .ezco-mde-comment-reply')
            const buttons = [...box.querySelectorAll('button')].filter((b) => b.getBoundingClientRect().width > 0).map((b) => Math.round(b.getBoundingClientRect().bottom))
            return { frameBottom: Math.round(frame.bottom), buttons }
        })
        t.expect(fit.buttons.length > 0 && fit.buttons.every((b) => b <= fit.frameBottom), `the composer’s buttons inside the note’s frame while typing (${JSON.stringify(fit)})`)
        await page.keyboard.press('Control+Enter')
        await t.within(page, async () => (await comment(page, id))?.replies.some((r) => r.body.includes(words)), 10_000, 'the reply written')
        await t.within(page, async () => (await messagesOf(page))?.some((m) => m.depth === 1 && m.text.includes(words)), 5000, 'the reply drawn in the card')
        t.expect((await cardsOf(page)).length === 1, 'the card still open after posting')
        t.step('react 👍 on the comment by its byline')
        await page.locator(`.ezco-mde-comment-message[data-comment="${id}"]`).first().hover()
        await clickOn(page, ownControl(page, id, '.is-react'))
        const cell = page.locator('.ezco-mde-emoji-cell').first()
        await waitFor(page, async () => (await cell.count()) > 0, 3000, 'the reactions')
        const emoji = (await cell.getAttribute('title')).replace(/^React /, '')
        await clickOn(page, cell)
        await t.within(page, async () => (await messagesOf(page))?.find((m) => m.id === id)?.chips.some((c) => c.includes(emoji)), 5000, `the ${emoji} under the comment`)
        await t.shot(page, 'reacted')
        t.step('a nested reply: Reply by my own reply’s byline')
        const mine = (await comment(page, id)).replies.find((r) => r.body.includes(words)).id
        await page.locator(`.ezco-mde-comment-message[data-comment="${mine}"]`).first().hover()
        await clickOn(page, ownControl(page, mine, '.is-reply'))
        const nested = await t.within(page, () => composerOf(page), 3000, 'the nested composer focused')
        t.eq(nested?.under, mine, 'the composer under the reply it answers')
        const deep = trimmedWord(sentence('Nested'))
        await typeKeys(page, deep)
        await t.shot(page, 'nested-composing')
        await page.keyboard.press('Control+Enter')
        await t.within(page, async () => (await comment(page, mine))?.replies.some((r) => r.body.includes(deep)), 10_000, 'the nested reply written')
        await t.within(page, async () => (await messagesOf(page))?.some((m) => m.depth === 2 && m.text.includes(deep)), 5000, 'the nested reply drawn under it (not folded away)')
        await t.shot(page, 'nested-posted')
    },
})

// Neighbour: the same thread, two browsers on one share.
scenarios.push({
    name: 'accept-c2-1n-shared-reply-nested',
    tags: ['comments', 'share', 'accept'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        const words = trimmedWord(sentence('Host'))
        await selectWord(host, 'together')
        await commentWithKey(host, words)
        t.step('the peer opens it and replies')
        const id = await t.within(peer, async () => (await tagsOf(peer)).length > 0 && openByTag(peer, words), 10_000, 'the host’s tag on the peer')
        await clickOn(peer, peer.locator('.ezco-mde-comment-card:not([hidden]) .ezco-mde-comment-reply-field').first())
        await t.within(peer, () => composerOf(peer), 3000, 'the peer’s composer')
        const back = trimmedWord(sentence('Peer'))
        await typeKeys(peer, back)
        await peer.keyboard.press('Control+Enter')
        await t.within(peer, async () => (await messagesOf(peer))?.some((m) => m.depth === 1 && m.text.includes(back)), 10_000, 'the reply on the peer')
        t.step('the host sees it, and answers it nested')
        await t.within(host, async () => (await comment(host, id))?.replies.some((r) => r.body.includes(back)), 10_000, 'the reply reaches the host')
        await openByTag(host, words)
        await t.within(host, async () => (await messagesOf(host))?.some((m) => m.depth === 1 && m.text.includes(back)), 5000, 'drawn in the host’s card')
        const rid = (await comment(host, id)).replies.find((r) => r.body.includes(back)).id
        await host.locator(`.ezco-mde-comment-message[data-comment="${rid}"]`).first().hover()
        await clickOn(host, ownControl(host, rid, '.is-reply'))
        await t.within(host, () => composerOf(host), 3000, 'the host’s nested composer')
        const deep = trimmedWord(sentence('Deep'))
        await typeKeys(host, deep)
        await host.keyboard.press('Control+Enter')
        await t.within(host, async () => (await messagesOf(host))?.some((m) => m.depth === 2 && m.text.includes(deep)), 10_000, 'nested on the host')
        t.step('the peer sees the nested reply (opening "1 reply" if folded)')
        await t.within(peer, async () => (await comment(peer, rid))?.replies.some((r) => r.body.includes(deep)), 10_000, 'the nested reply reaches the peer')
        const toggle = peer.locator('.ezco-mde-comment-card:not([hidden]) .ezco-mde-comment-replies-toggle').first()
        if (!(await messagesOf(peer))?.some((m) => m.depth === 2) && (await toggle.count())) await clickOn(peer, toggle)
        await t.within(peer, async () => (await messagesOf(peer))?.some((m) => m.depth === 2 && m.text.includes(deep)), 5000, 'nested on the peer')
        await t.shots('nested-both')
    },
})

// Neighbour: a reaction clicked again is taken back.
scenarios.push({
    name: 'accept-c2-1n-reaction-toggles',
    tags: ['comments', 'accept'],
    async run(t) {
        const page = await t.side('reader', '')
        const id = await openDemoThread(page)
        await clickOn(page, ownControl(page, id, '.is-react'))
        await clickOn(page, page.locator('.ezco-mde-emoji-cell[title="React 🎉"]').first())
        await t.within(page, async () => (await messagesOf(page))?.find((m) => m.id === id)?.chips.some((c) => c.includes('🎉')), 5000, 'the 🎉 chip')
        t.step('the chip clicked: taken back')
        await clickOn(page, page.locator(`.ezco-mde-comment-message[data-comment="${id}"] .ezco-mde-comment-reaction`, { hasText: '🎉' }).first())
        await t.within(page, async () => !(await messagesOf(page))?.find((m) => m.id === id)?.chips.some((c) => c.includes('🎉')), 5000, 'the 🎉 gone')
        t.expect((await cardsOf(page)).length === 1, 'the card still open')
        await t.shot(page, 'taken-back')
    },
})

// Neighbour: a reply three deep (a reply to a nested reply) is shown, indented.
scenarios.push({
    name: 'accept-c2-1n-three-deep',
    tags: ['comments', 'accept'],
    async run(t) {
        const page = await t.side('reader', '')
        const id = await openDemoThread(page)
        let parent = (await comment(page, id)).replies[0].id
        for (const depth of [2, 3]) {
            t.step(`reply at depth ${depth}`)
            await page.locator(`.ezco-mde-comment-message[data-comment="${parent}"]`).first().hover()
            await clickOn(page, ownControl(page, parent, '.is-reply'))
            await t.within(page, () => composerOf(page), 3000, 'the composer')
            const w = trimmedWord(sentence(`Depth${depth}`))
            await typeKeys(page, w)
            await page.keyboard.press('Control+Enter')
            await t.within(page, async () => (await comment(page, parent))?.replies.some((r) => r.body.includes(w)), 10_000, 'written')
            await t.within(page, async () => (await messagesOf(page))?.some((m) => m.depth === depth && m.text.includes(w)), 5000, `drawn at depth ${depth}`)
            parent = (await comment(page, parent)).replies.find((r) => r.body.includes(w)).id
        }
        const lefts = await page.evaluate(() => [...document.querySelectorAll('.ezco-mde-comment-card:not([hidden]) .ezco-mde-comment-message:not(.is-composer) .ezco-mde-comment-author')].map((a) => Math.round(a.getBoundingClientRect().left)))
        t.log('byline lefts', JSON.stringify(lefts))
        t.expect(new Set(lefts).size >= 3, `three indents visible (${JSON.stringify(lefts)})`)
        await t.shot(page, 'three-deep')
    },
})

// --- Item 2 -------------------------------------------------------------------

scenarios.push({
    name: 'accept-c2-2-no-resolve-button',
    tags: ['comments', 'accept'],
    async run(t) {
        const page = await t.side('reader', '')
        const id = await openDemoThread(page)
        t.step('no Resolve on the card, pointed at or not')
        t.eq(await resolveControls(page), [], 'no Resolve control on the card')
        for (const m of await messagesOf(page)) {
            await page.locator(`.ezco-mde-comment-message[data-comment="${m.id}"]`).first().hover()
            await frames(page)
            t.eq(await resolveControls(page), [], `no Resolve with ${m.author} pointed at`)
        }
        await t.shot(page, 'no-resolve')
        t.step('the menu still resolves it')
        await clickOn(page, ownControl(page, id, '.ezco-mde-comment-menu-button'))
        await t.within(page, async () => (await menuOf(page))?.items.includes('Resolve'), 3000, 'Resolve in the menu')
        await clickOn(page, page.locator('.ezco-mde-comment-menu [role^="menuitem"]', { hasText: 'Resolve' }).first())
        await t.within(page, async () => (await comment(page, id))?.resolved, 5000, 'resolved')
        await t.shot(page, 'resolved')
    },
})

// Neighbour: the panel's cards carry no Resolve either.
scenarios.push({
    name: 'accept-c2-2n-panel-no-resolve',
    tags: ['comments', 'accept'],
    async run(t) {
        const page = await t.side('reader', '')
        await demoComment(page)
        await intoNote(page)
        await page.keyboard.press('Control+Shift+KeyM')
        await t.within(page, async () => (await panelOf(page)).cards > 0, 5000, 'the panel')
        const card = page.locator('.ezco-mde-comment-margin .ezco-mde-comment-card').first()
        await card.hover()
        await frames(page)
        t.eq(await resolveControls(page, '.ezco-mde-comment-margin'), [], 'no Resolve in the panel, pointed at')
        await clickOn(page, card)
        await frames(page)
        t.eq(await resolveControls(page, '.ezco-mde-comment-margin'), [], 'no Resolve in the panel, clicked')
        await t.shot(page, 'panel')
    },
})

// Neighbour: a reopened thread shows no Reopen button either (the menu has it).
scenarios.push({
    name: 'accept-c2-2n-resolved-no-reopen-button',
    tags: ['comments', 'accept'],
    async run(t) {
        const page = await t.side('reader', '')
        const id = await openDemoThread(page)
        await clickOn(page, ownControl(page, id, '.ezco-mde-comment-menu-button'))
        await t.within(page, async () => (await menuOf(page))?.items.includes('Resolve'), 3000, 'Resolve in the menu')
        await clickOn(page, page.locator('.ezco-mde-comment-menu [role^="menuitem"]', { hasText: 'Resolve' }).first())
        await t.within(page, async () => (await comment(page, id))?.resolved, 5000, 'resolved')
        if (!(await cardsOf(page)).length) await clickOn(page, (await tagOf(page, 'Even to tools')).tag)
        await t.within(page, async () => (await cardsOf(page)).length === 1, 3000, 'the resolved card open')
        t.eq(await resolveControls(page), [], 'no Reopen button on the resolved card')
        await t.shot(page, 'resolved-card')
        await cardStill(page)
        await clickOn(page, ownControl(page, id, '.ezco-mde-comment-menu-button'))
        await t.within(page, async () => (await menuOf(page))?.items.includes('Reopen'), 3000, 'Reopen in the menu')
        await clickOn(page, page.locator('.ezco-mde-comment-menu [role^="menuitem"]', { hasText: 'Reopen' }).first())
        await t.within(page, async () => (await comment(page, id))?.resolved === false, 5000, 'open again')
    },
})

// --- Item 3 -------------------------------------------------------------------

scenarios.push({
    name: 'accept-c2-3-panel-no-head',
    tags: ['comments', 'accept'],
    async run(t) {
        const page = await t.side('reader', '')
        await demoComment(page)
        await intoNote(page)
        await page.keyboard.press('Control+Shift+KeyM')
        await t.within(page, async () => (await panelOf(page)).cards > 0, 5000, 'the panel')
        t.expect(!(await panelOf(page)).head, 'no ezco-mde-comment-margin-head')
        const top = await page.evaluate(() => {
            const m = document.querySelector('.ezco-mde-comment-margin')
            const first = m?.firstElementChild
            return { first: first?.className ?? null, text: (m?.innerText ?? '').split('\n')[0] }
        })
        t.log('panel top', JSON.stringify(top))
        t.expect(!/\bcomments?\b/i.test(top.text) || /^@/.test(top.text), `no title over the cards (${JSON.stringify(top)})`)
        await t.shot(page, 'panel')
        t.step('⌘⇧M again puts it away (no chevron needed)')
        await page.keyboard.press('Control+Shift+KeyM')
        await t.within(page, async () => !(await panelOf(page)).shown, 5000, 'the panel put away')
    },
})

// Neighbour: the palette shows and hides the panel (the head's chevron is gone).
scenarios.push({
    name: 'accept-c2-3n-palette-toggles',
    tags: ['comments', 'accept'],
    async run(t) {
        const page = await t.side('reader', '')
        await demoComment(page)
        await intoNote(page)
        t.step('palette: show')
        const t0 = Date.now()
        await runCommand(page, 'comments panel')
        await t.within(page, async () => (await panelOf(page)).cards > 0, 5000, 'shown from the palette')
        t.expect(!(await panelOf(page)).head, 'no head')
        t.log('shown after', Date.now() - t0, 'ms')
        await t.shot(page, 'shown')
        t.step('palette: hide')
        await intoNote(page)
        await runCommand(page, 'comments panel')
        await t.within(page, async () => !(await panelOf(page)).shown, 5000, 'hidden from the palette')
    },
})

// Neighbour: a note with no comments: the panel asked for shows no head and
// nothing that pretends to be one.
scenarios.push({
    name: 'accept-c2-3n-empty-note',
    tags: ['comments', 'accept'],
    async run(t) {
        const page = await t.host()
        await waitFor(page, () => page.evaluate(() => window.editor.getText().length > 0), 10_000, 'sharing.md')
        await intoNote(page)
        const count = await page.evaluate(() => window.editor.storage.comments.comments().length)
        t.log('comments in sharing.md', count)
        await page.keyboard.press('Control+Shift+KeyM')
        await t.settled([page])
        await frames(page)
        const p = await panelOf(page)
        t.log(JSON.stringify(p))
        t.expect(!p.head, 'no head on an empty panel')
        const text = await page.evaluate(() => document.querySelector('.ezco-mde-comment-margin')?.innerText.trim() ?? '')
        t.log('empty panel text', JSON.stringify(text))
        await t.shot(page, 'empty')
    },
})

// --- Item 4 -------------------------------------------------------------------

for (const width of [800, 600]) {
    scenarios.push({
        name: `accept-c2-4-narrow-${width}`,
        tags: ['comments', 'accept'],
        async run(t) {
            const page = await t.side('reader', '')
            await page.setViewportSize({ width, height: 900 })
            const { id } = await demoComment(page)
            t.step('the tag clicked: the card under its words, no panel')
            await openByTag(page, 'Even to tools')
            let p = await panelOf(page)
            t.expect(!p.shown && !p.overlay, `no panel by itself on a tag (${JSON.stringify(p)})`)
            await t.shot(page, 'tag-card')
            await page.keyboard.press('Escape')
            t.step('a new comment posted: no panel')
            await selectWord(page, 'Comments')
            await commentWithKey(page, trimmedWord(sentence('Narrow')))
            p = await panelOf(page)
            t.expect(!p.shown && !p.overlay, `no panel by itself on posting (${JSON.stringify(p)})`)
            t.step('pointer to the right edge: nothing slides out')
            await page.mouse.move(width - 3, 400)
            await frames(page)
            await frames(page)
            p = await panelOf(page)
            t.expect(!p.shown && !p.overlay, `nothing out at the edge (${JSON.stringify(p)})`)
            t.step('⌘⇧M opens it, beside the note (or not at all with no room)')
            await intoNote(page)
            await page.keyboard.press('Control+Shift+KeyM')
            await t.settled([page])
            await stillLayout(page, id)
            p = await panelOf(page)
            t.log(JSON.stringify(p))
            t.expect(!p.overlay, 'no overlay')
            if (p.shown) t.expect(p.left >= p.textRight - 2, `beside, not over the text (${p.left} vs ${p.textRight})`)
            if (width === 800) t.expect(p.shown && p.cards > 0, 'at 800 the panel is out with its cards')
            await t.shot(page, 'asked')
        },
    })
}

// Neighbour: wide with the panel out, then narrowed, then wide again: it
// never turns into a sliding overlay, and it is back when wide.
scenarios.push({
    name: 'accept-c2-4n-resize-with-panel',
    tags: ['comments', 'accept'],
    async run(t) {
        const page = await t.side('reader', '')
        await demoComment(page)
        await intoNote(page)
        await page.keyboard.press('Control+Shift+KeyM')
        await t.within(page, async () => (await panelOf(page)).cards > 0, 5000, 'the panel')
        for (const width of [1000, 700, 1000, 520, 1400]) {
            await page.setViewportSize({ width, height: 900 })
            await t.settled([page])
            await frames(page)
            const p = await panelOf(page)
            t.log(width, JSON.stringify(p))
            t.expect(!p.overlay, `${width}: no overlay`)
            if (p.shown) t.expect(p.left >= p.textRight - 2, `${width}: beside the text (${p.left} vs ${p.textRight})`)
            await t.shot(page, `w${width}`)
            if (width >= 1000) t.expect(p.shown, `${width}: the panel out (asked for, room enough)`)
        }
    },
})

// Neighbour: narrow, the panel not asked for, a reload: still not out; asked
// for, a reload: out (the choice kept), beside.
scenarios.push({
    name: 'accept-c2-4n-reload-keeps-choice',
    tags: ['comments', 'accept'],
    async run(t) {
        const page = await t.side('reader', '')
        const reload = async () => {
            await page.reload()
            await ready(page, { withText: true })
            await demoComment(page)
            await t.settled([page])
            await frames(page)
        }
        await demoComment(page)
        // The maintainer's path: a fresh browser, ⌘⇧M, a reload. (Found:
        // this first choice is not kept; after a reload that preceded it,
        // the same steps are.)
        for (const width of [1400, 800]) {
            t.step(`${width}: asked for, reloaded`)
            await page.setViewportSize({ width, height: 900 })
            await intoNote(page)
            if (!(await panelOf(page)).shown) await page.keyboard.press('Control+Shift+KeyM')
            await t.within(page, async () => (await panelOf(page)).cards > 0, 5000, 'asked for')
            await idle(page)
            await reload()
            const p = (await t.within(page, async () => { const q = await panelOf(page); return q.shown ? q : null }, 5000, `${width}: out again after the reload`)) ?? (await panelOf(page))
            t.expect(!p.overlay, `${width}: beside, not over (${JSON.stringify(p)})`)
            await t.shot(page, `reloaded-${width}`)
        }
        t.step('800: put away, reloaded: still away')
        await intoNote(page)
        if ((await panelOf(page)).shown) await page.keyboard.press('Control+Shift+KeyM')
        await t.within(page, async () => !(await panelOf(page)).shown, 5000, 'put away')
        await idle(page)
        await reload()
        t.expect(!(await panelOf(page)).shown, 'not out after a reload, put away')
    },
})

// --- Item 5 -------------------------------------------------------------------

/** A second comment near the top, the panel out, at the top of the note. */
async function twoInPanel(t, page) {
    const { id } = await demoComment(page)
    await page.evaluate(() => window.scrollTo(0, 0))
    await selectWord(page, 'Features')
    await commentWithKey(page, trimmedWord(sentence('Top')))
    await waitFor(page, () => page.evaluate(() => window.editor.storage.comments.comments().filter((c) => c.target.range).length >= 2), 10_000, 'two comments')
    await page.keyboard.press('Control+Shift+KeyM')
    await t.within(page, async () => (await panelOf(page)).cards >= 2, 5000, 'both cards in the panel')
    await t.settled([page])
    await frames(page)
    return id
}

const strengthRight = async (t, page, label) => {
    const s = await t.within(page, async () => {
        const all = Object.values(await strengthOf(page))
        return all.length >= 2 && all.every((x) => (x.inView ? x.opacity === 1 : x.opacity < 1)) ? all : null
    }, 3000, `${label}: the cards in view opaque, the others faded`)
    t.log(label, JSON.stringify(s ?? (await strengthOf(page))))
}

for (const width of [1400, 1000]) {
    scenarios.push({
        name: `accept-c2-5-wheel-${width}`,
        tags: ['comments', 'accept'],
        async run(t) {
            const page = await t.side('reader', '')
            if (width !== 1400) await page.setViewportSize({ width, height: 900 })
            const demo = await twoInPanel(t, page)
            await strengthRight(t, page, 'start')
            await t.shot(page, 'start')
            t.step('the wheel only, down until the demo’s comment is in view')
            let seen = false
            for (let i = 0; i < 150 && !seen; i++) {
                await page.mouse.move(Math.round(width * 0.4), 450)
                await page.mouse.wheel(0, 800)
                await frames(page)
                seen = !!(await strengthOf(page))[demo]?.inView
            }
            t.expect(seen, 'the wheel brought the demo’s comment into view')
            await t.settled([page])
            await frames(page)
            await strengthRight(t, page, 'scrolled')
            await t.shot(page, 'scrolled')
            t.step('back up with the wheel')
            for (let i = 0; i < 150; i++) {
                await page.mouse.wheel(0, -1200)
                await frames(page)
                const now = await strengthOf(page)
                if (Object.entries(now).some(([k, v]) => k !== demo && v.inView)) break
            }
            await t.settled([page])
            await frames(page)
            await strengthRight(t, page, 'back up')
            await t.shot(page, 'back-up')
        },
    })
}

// Neighbour: scrolled by the keyboard (the caret to the end, Ctrl+End, then back Ctrl+Home).
scenarios.push({
    name: 'accept-c2-5n-keyboard-scroll',
    tags: ['comments', 'accept'],
    async run(t) {
        const page = await t.side('reader', '')
        await twoInPanel(t, page)
        await intoNote(page)
        await page.keyboard.press('Control+End')
        await t.settled([page])
        // The note's scroll standing still for five frame pairs running.
        let last = -1
        let same = 0
        const trail = []
        for (let i = 0; i < 200 && same < 5; i++) {
            await frames(page)
            const now = await page.evaluate(() => Math.round(document.querySelector('.mac-body').scrollTop))
            trail.push(now)
            same = now === last ? same + 1 : 0
            last = now
        }
        t.log('scrollTop trail after Ctrl+End', JSON.stringify(trail.filter((v, i) => v !== trail[i - 1])))
        await stillLayout(page)
        await frames(page)
        await strengthRight(t, page, 'Ctrl+End')
        const boxes = await page.evaluate(() => [...document.querySelectorAll('.ezco-mde-comment-margin .ezco-mde-comment-card')].map((c) => {
            const r = c.getBoundingClientRect()
            return { id: c.dataset.comment.slice(-30), hidden: c.hidden, top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), opacity: getComputedStyle(c).opacity }
        }))
        t.log('panel cards at the end', JSON.stringify(boxes), JSON.stringify(await panelOf(page)))
        const demo = await page.evaluate(() => window.editor.storage.comments.comments().find((c) => c.body.includes('Even to tools')).id)
        const words = await page.evaluate((cid) => { const c = window.editor.storage.comments.comments().find((x) => x.id === cid); return Math.round(window.editor.view.coordsAtPos(c.target.range.from).top) }, demo)
        const card = await page.evaluate((cid) => { const c = document.querySelector(`.ezco-mde-comment-margin .ezco-mde-comment-card[data-comment="${CSS.escape(cid)}"]`); const r = c?.getBoundingClientRect(); return r && r.height > 0 && !c.hidden ? Math.round(r.top) : null }, demo)
        t.expect(card !== null && Math.abs(card - words) < 60, `the demo comment’s card drawn level with its words, in view (card ${card}, words ${words})`)
        // What a person sees there: the element at the card's place, and every
        // ancestor that could clip it.
        const seen = await page.evaluate((cid) => {
            const c = document.querySelector(`.ezco-mde-comment-margin .ezco-mde-comment-card[data-comment="${CSS.escape(cid)}"]`)
            const r = c.getBoundingClientRect()
            const at = document.elementFromPoint(r.left + 40, r.top + 15)
            const clips = []
            for (let el = c.parentElement; el; el = el.parentElement) {
                const st = getComputedStyle(el)
                if (st.overflow !== 'visible' || st.opacity !== '1' || st.visibility !== 'visible' || st.clipPath !== 'none') {
                    const b = el.getBoundingClientRect()
                    clips.push(`${el.className.toString().slice(0, 40)} ov=${st.overflow} op=${st.opacity} vis=${st.visibility} [${Math.round(b.top)},${Math.round(b.bottom)}]`)
                }
            }
            return { inCard: !!at && c.contains(at), at: at?.className?.toString().slice(0, 60), visibility: getComputedStyle(c).visibility, clips }
        }, demo)
        t.log('at the card', JSON.stringify(seen))
        t.expect(seen.inCard, `the card is what is under its own place (${JSON.stringify(seen)})`)
        await t.shot(page, 'end')
        // The words where the editor says they are: what is drawn there.
        const there = await page.evaluate((cid) => {
            const c = window.editor.storage.comments.comments().find((x) => x.id === cid)
            const at = window.editor.view.coordsAtPos(c.target.range.from + 2)
            const el = document.elementFromPoint(at.left + 2, (at.top + at.bottom) / 2)
            return { x: Math.round(at.left), y: Math.round(at.top), el: el?.className?.toString().slice(0, 50), text: el?.textContent?.slice(0, 30) }
        }, demo)
        t.log('at the words', JSON.stringify(there))
        // (The element under that point is one piece of the range: the
        // first character is a piece of its own since m5 comments-3.)
        t.expect(/ravels/.test(there.text ?? ''), `the commented words drawn where the editor places them (${JSON.stringify(there)})`)
        await page.keyboard.press('Control+Home')
        await t.settled([page])
        await frames(page)
        await strengthRight(t, page, 'Ctrl+Home')
        await t.shot(page, 'home')
    },
})

export { scenarios }
