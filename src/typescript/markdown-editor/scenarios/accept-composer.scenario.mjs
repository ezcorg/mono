// SPDX-License-Identifier: AGPL-3.0-only
// ==============================================================================
// Mission 10, item 2: the comment composers, as the maintainer asked
// ==============================================================================
//
// The maintainer, of the composer for a new comment:
//
//   "Remove the `ezco-mde-comment-head` portion. At most, include the
//    current author's icon (not their full name, or @) in a separate column
//    to the (top) left of the composer input."
//   "Remove the "Cancel" button. Turn "Comment" into a simple icon button.
//    Remove its colored border (if it has one)."
//   "Pressing delete/backspace in the input should delete the draft (and
//    close the component)."
//
// The browser suite (`comment-margin.test.ts`, "The composers") measures
// this in Chromium. This drives the demo in both engines, as a person
// does, through every way out of a composer now that Cancel is gone:
//
// - `composer-ways-out`: the composer's look (no head, no name, one icon
//   button with no border, one row tall); Backspace in the empty field
//   closes it and leaves no tag; a press elsewhere closes it with what
//   was typed kept as a draft, which its tag brings back; emptied, Delete
//   gives it up; Tab goes to the button and round to the field; Enter on
//   the button posts.
// - `composer-reply-and-edit`: a thread's reply field holds its icon
//   button inside it and keeps its height; Backspace in it, empty, puts
//   it back to rest; an edit has Save and no Cancel, and Backspace in the
//   emptied edit deletes nothing; Escape leaves the edit.

import { waitFor, clickOn, clickAt, typeKeys, frames, drawn, idle } from './lib.mjs'
import { selectWord, cardsOf, demoComment } from './accept-comments.scenario.mjs'

export const scenarios = []

const DRAFT = '.ezco-mde-comment-card.is-draft'

/** The composer for a new comment, as drawn: its parts and their boxes. */
const composerOf = (page) =>
    page.evaluate((sel) => {
        const card = document.querySelector(sel)
        if (!card) return null
        const box = (el) => {
            if (!el) return null
            const r = el.getBoundingClientRect()
            return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }
        }
        const buttons = [...card.querySelectorAll('button')]
        const post = buttons[0]
        const style = post ? getComputedStyle(post) : null
        return {
            card: box(card),
            head: card.querySelectorAll('.ezco-mde-comment-head, .ezco-mde-comment-author').length,
            text: card.querySelector('.ezco-mde-comment-text')?.textContent ?? '',
            said: card.textContent,
            disc: box(card.querySelector('.ezco-mde-comment-avatar')),
            input: box(card.querySelector('.ezco-mde-comment-input')),
            buttons: buttons.map((b) => ({ name: b.getAttribute('aria-label'), text: b.textContent, title: b.title, disabled: b.disabled, svg: !!b.querySelector('svg') })),
            post: box(post),
            border: style ? [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth] : null,
            focus: document.activeElement === post ? 'button' : document.activeElement?.closest('.ezco-mde-comment-input') ? 'field' : document.activeElement?.tagName ?? null,
        }
    }, DRAFT)

/** The draft's tag in the line, if one is drawn. */
const draftTag = (page) => page.evaluate(() => {
    const tag = document.querySelector('.ezco-mde-body .ezco-mde-comment-tag[data-kind="draft"]')
    return tag ? { open: tag.classList.contains('is-open') } : null
})

/** What is kept of a new comment's draft in this browser. */
const keptDraft = (page) => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('ezco-mde-comment-draft:') && k.includes(':new:')).map((k) => localStorage.getItem(k)))

/** The comment key on the selection, the composer holding the focus. */
async function compose(page) {
    // The key is the note's: wait until the note has the focus (it comes
    // back a frame after a composer closes).
    await waitFor(page, () => page.evaluate(() => window.editor.view.hasFocus() && !window.editor.state.selection.empty), 3000, 'the note to hold the focus, its words selected')
    await page.keyboard.press('Control+Alt+KeyM')
    await waitFor(page, async () => (await composerOf(page))?.focus === 'field', 5000, 'the composer to take the focus')
    await frames(page)
}

const gone = (page, what) => waitFor(page, async () => (await composerOf(page)) === null, 3000, what)

scenarios.push({
    name: 'composer-ways-out',
    tags: ['comments', 'composer', 'accept'],
    async run(t) {
        const page = await t.side('reader', '')
        await demoComment(page)
        await selectWord(page, 'supports')
        const selected = await page.evaluate(() => [window.editor.state.selection.from, window.editor.state.selection.to])
        await compose(page)

        t.step('the look: the disc, the field, one icon button; no head, no name, no Cancel')
        const look = await composerOf(page)
        t.log('composer', JSON.stringify(look))
        t.eq(look.head, 0, 'no head and no author’s name')
        t.expect(!/@|theo/.test(look.said), `the card says no name (${JSON.stringify(look.said)})`)
        t.expect(look.disc && look.input && look.disc.right <= look.input.left && Math.abs(look.disc.top - look.input.top) <= 4, `the disc in its own column at the field’s top left (${JSON.stringify([look.disc, look.input])})`)
        t.eq(look.buttons.length, 1, 'one button')
        t.eq(look.buttons[0].name, 'Comment', 'named Comment')
        t.eq(look.buttons[0].text, '', 'an icon: no text (and so no Cancel)')
        t.expect(look.buttons[0].svg, 'drawn as SVG')
        t.expect(/Enter/.test(look.buttons[0].title), `its title says the key (${look.buttons[0].title})`)
        t.expect(look.buttons[0].disabled, 'disabled while nothing is typed')
        t.expect(look.post.width >= 24 && look.post.height >= 24, `a 24px target (${look.post.width}×${look.post.height})`)
        t.eq(look.border.join(' '), '0px 0px 0px 0px', 'no border')
        t.expect(look.card.height < 60, `one row tall (${look.card.height})`)
        await t.shot(page, 'empty')

        t.step('Backspace in the empty field: closed, no tag, the caret back in the note at the words’ end')
        await page.keyboard.press('Backspace')
        await gone(page, 'Backspace closes the empty composer')
        await frames(page)
        t.eq(await draftTag(page), null, 'no draft tag in the line')
        t.eq((await keptDraft(page)).length, 0, 'nothing kept')
        await t.within(page, () => page.evaluate(() => window.editor.view.hasFocus()), 3000, 'the note holds the focus')
        // (Not the words selected: one press more of the key would delete
        // them. Host review m118, 1.)
        t.eq(await page.evaluate(() => [window.editor.state.selection.from, window.editor.state.selection.to]), [selected[1], selected[1]], 'its caret at the end of the words')
        await t.shot(page, 'closed')

        t.step('typed, then a press elsewhere in the note: closed, the text kept as a draft')
        // (The word selected again: giving the draft up left a caret.)
        await selectWord(page, 'supports')
        await compose(page)
        await typeKeys(page, 'Kept')
        await t.within(page, async () => (await composerOf(page))?.buttons[0].disabled === false, 3000, 'the button armed by the text')
        const elsewhere = await page.locator('.ezco-mde-body h2').first().boundingBox()
        await clickAt(page, elsewhere.x + 24, elsewhere.y + elsewhere.height / 2)
        await gone(page, 'a press elsewhere closes the composer')
        await t.within(page, async () => (await draftTag(page))?.open === false, 3000, 'the draft’s dashed tag stays in the line')
        t.expect((await keptDraft(page)).includes('Kept'), 'the text is kept')
        t.expect(await page.evaluate(() => window.editor.view.hasFocus() && window.editor.state.selection.empty), 'the press is the note’s: its caret is there')
        await t.shot(page, 'kept')

        t.step('the tag pressed: the composer back with the text; emptied, Delete gives it up')
        await clickOn(page, page.locator('.ezco-mde-body .ezco-mde-comment-tag[data-kind="draft"]').first())
        await t.within(page, async () => { const c = await composerOf(page); return c?.text === 'Kept' && c.focus === 'field' }, 5000, 'the composer back with what was typed')
        await page.keyboard.press('Control+KeyA')
        await drawn(page)
        await page.keyboard.press('Delete')
        await t.within(page, async () => (await composerOf(page))?.text === '', 3000, 'Delete deletes the text')
        await frames(page)
        t.expect((await composerOf(page)) !== null, 'the key that empties the field leaves it open')
        await page.keyboard.press('Delete')
        await gone(page, 'Delete in the empty field closes it')
        await t.within(page, async () => (await draftTag(page)) === null, 3000, 'no tag stays')
        t.eq((await keptDraft(page)).length, 0, 'nothing kept')

        t.step('Tab to the button and round; Enter on it posts')
        await selectWord(page, 'supports')
        await compose(page)
        const words = `By the button ${Math.random().toString(36).slice(2, 7)}`
        await typeKeys(page, words)
        await page.keyboard.press('Tab')
        await t.within(page, async () => (await composerOf(page))?.focus === 'button', 3000, 'Tab reaches the button')
        await t.shot(page, 'button-focused')
        await page.keyboard.press('Shift+Tab')
        await t.within(page, async () => (await composerOf(page))?.focus === 'field', 3000, 'Shift+Tab goes back to the field')
        await page.keyboard.press('Tab')
        await t.within(page, async () => (await composerOf(page))?.focus === 'button', 3000, 'Tab again')
        await page.keyboard.press('Tab')
        await t.within(page, async () => (await composerOf(page))?.focus === 'field', 3000, 'Tab from the button comes round to the field')
        await page.keyboard.press('Tab')
        await t.within(page, async () => (await composerOf(page))?.focus === 'button', 3000, 'and on to the button')
        await page.keyboard.press('Enter')
        await t.within(page, () => page.evaluate((w) => window.editor.storage.comments.comments().some((c) => c.body.includes(w)), words), 10_000, 'the comment posted')
        await gone(page, 'the composer closes on posting')
        await idle(page)
    },
})

/** The reply field of the open card: the field's box, the button in it. */
const replyOf = (page) =>
    page.evaluate(() => {
        const card = [...document.querySelectorAll('.ezco-mde-comment-card')].find((c) => !c.hidden && c.getBoundingClientRect().height > 0 && c.querySelector('.ezco-mde-comment-reply'))
        const foot = card?.querySelector('.ezco-mde-comment-reply')
        if (!foot) return null
        const box = (el) => {
            if (!el) return null
            const r = el.getBoundingClientRect()
            return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, height: r.height }
        }
        const field = foot.querySelector('.ezco-mde-comment-reply-field')
        const post = foot.querySelector('.ezco-mde-comment-reply-field button')
        return {
            field: box(field),
            composing: field.classList.contains('is-composing'),
            buttons: [...foot.querySelectorAll('button')].map((b) => [b.getAttribute('aria-label'), b.textContent]),
            post: box(post),
            text: foot.querySelector('.ezco-mde-comment-text')?.textContent ?? null,
            border: getComputedStyle(field).borderTopColor,
            // The same tokens, as this engine computes them.
            accent: (() => { const probe = document.createElement('span'); probe.style.color = 'var(--ezco-mde-accent)'; field.append(probe); const c = getComputedStyle(probe).color; probe.remove(); return c })(),
            strong: (() => { const probe = document.createElement('span'); probe.style.color = 'color-mix(in srgb, var(--ezco-mde-fg) 35%, transparent)'; field.append(probe); const c = getComputedStyle(probe).color; probe.remove(); return c })(),
            fill: post ? getComputedStyle(post).backgroundColor : null,
            focused: !!document.activeElement?.closest('.ezco-mde-comment-reply .ezco-mde-comment-input'),
            atRest: document.activeElement === field,
        }
    })

scenarios.push({
    name: 'composer-reply-and-edit',
    tags: ['comments', 'composer', 'accept'],
    async run(t) {
        const page = await t.side('reader', '')
        const { id, tag } = await demoComment(page)
        await clickOn(page, tag)
        await t.within(page, async () => (await cardsOf(page)).length === 1, 5000, 'the thread open')
        await frames(page)
        const rest = await replyOf(page)

        t.step('Reply… pressed: the icon button inside the field, the field as tall as at rest')
        await clickOn(page, page.locator('.ezco-mde-comment-reply-field').first())
        await t.within(page, async () => (await replyOf(page))?.focused, 3000, 'the field takes the caret')
        await frames(page)
        const open = await replyOf(page)
        t.log('reply', JSON.stringify(open))
        t.eq(open.buttons, [['Reply', '']], 'one icon button, named Reply')
        t.expect(open.post.left >= open.field.left && open.post.right <= open.field.right && open.post.top >= open.field.top && open.post.bottom <= open.field.bottom, `the button inside the field (${JSON.stringify([open.post, open.field])})`)
        t.expect(Math.abs(open.field.height - rest.field.height) < 1, `the field keeps its height (${rest.field.height} → ${open.field.height})`)
        // (The fix round's 7: a stronger hairline while it is written in,
        // the ink at 35%, never the accent; the button a disc that is not
        // the accent's either.)
        await t.within(page, async () => { const r = await replyOf(page); return r.border === r.strong }, 3000, 'the field written in takes the stronger neutral hairline')
        t.expect(open.border !== open.accent && open.fill !== open.accent, `no accent on the field or its button (${open.border}, ${open.fill}, accent ${open.accent})`)
        await t.shot(page, 'reply-open')

        t.step('typed and deleted; Backspace in the empty field puts it back to rest, nothing kept')
        await typeKeys(page, 'x')
        await page.keyboard.press('Backspace')
        await t.within(page, async () => (await replyOf(page))?.text === '', 3000, 'Backspace deletes the character')
        await frames(page)
        t.expect((await replyOf(page)).composing, 'the emptied field stays open')
        await page.keyboard.press('Backspace')
        await t.within(page, async () => { const r = await replyOf(page); return r && !r.composing && r.atRest }, 3000, 'the field back at rest, holding the focus')
        t.eq(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.endsWith(':reply')).length), 0, 'no reply draft kept')
        t.eq((await cardsOf(page)).length, 1, 'the thread still open')

        t.step('the reader’s own reply edited: Save, no Cancel; Backspace in the emptied edit deletes nothing; Escape leaves it')
        const mine = page.locator('.ezco-mde-comment-card .ezco-mde-comment-message.is-mine').first()
        const before = await page.evaluate((cid) => JSON.stringify(window.editor.storage.comments.comments().find((c) => c.id === cid)?.replies.map((r) => r.body)), id)
        await mine.locator(':scope > .ezco-mde-comment-bubble').hover()
        await clickOn(page, mine.locator(':scope > .ezco-mde-comment-bubble .ezco-mde-comment-menu-button'))
        await clickOn(page, page.locator('.ezco-mde-comment-menu [role^="menuitem"]', { hasText: 'Edit' }).first())
        await t.within(page, () => page.evaluate(() => !!document.activeElement?.closest('.ezco-mde-comment-bubble.is-editing')), 3000, 'the edit takes the caret')
        const editing = () => page.evaluate(() => {
            const bubble = document.querySelector('.ezco-mde-comment-bubble.is-editing')
            if (!bubble) return null
            // (Save is inside the edit's box, the fix round's 1: no foot. The
            // box is a soft fill with no hairline, the second reader's 1.)
            const field = bubble.querySelector(':scope > .ezco-mde-comment-content.is-editing')
            const save = field?.querySelector(':scope > button')
            const f = field?.getBoundingClientRect()
            const b = save?.getBoundingClientRect()
            return { inField: !!f && !!b && b.left >= f.left && b.right <= f.right && b.top >= f.top && b.bottom <= f.bottom, foot: !!bubble.querySelector('.ezco-mde-comment-foot'), border: field ? getComputedStyle(field).borderTopWidth : null, fill: field ? getComputedStyle(field).backgroundColor : null, buttons: [...(field?.querySelectorAll(':scope > button') ?? [])].map((b) => [b.getAttribute('aria-label'), b.textContent, b.disabled]), cancel: [...bubble.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Cancel'), text: bubble.querySelector('.ezco-mde-comment-text')?.textContent ?? '' }
        })
        const edit = await editing()
        t.eq(edit.buttons, [['Save', '', false]], 'one icon button, named Save')
        t.expect(edit.inField && !edit.foot && edit.border === '0px' && edit.fill !== 'rgba(0, 0, 0, 0)', `Save inside the edit's box, a fill with no hairline; no foot (${JSON.stringify(edit)})`)
        t.expect(!edit.cancel, 'no Cancel')
        await t.shot(page, 'edit')
        await page.keyboard.press('Control+KeyA')
        await drawn(page)
        await page.keyboard.press('Backspace')
        await t.within(page, async () => (await editing())?.text === '', 3000, 'the text deleted')
        t.eq((await editing()).buttons, [['Save', '', true]], 'nothing to save: the button disabled')
        await page.keyboard.press('Backspace')
        await page.keyboard.press('Delete')
        await frames(page)
        t.expect((await editing()) !== null, 'the edit stays open')
        t.eq(await page.evaluate((cid) => JSON.stringify(window.editor.storage.comments.comments().find((c) => c.id === cid)?.replies.map((r) => r.body)), id), before, 'the comment is not deleted')
        await page.keyboard.press('Escape')
        await t.within(page, async () => (await editing()) === null, 3000, 'Escape leaves the edit')
        t.eq(await page.evaluate((cid) => JSON.stringify(window.editor.storage.comments.comments().find((c) => c.id === cid)?.replies.map((r) => r.body)), id), before, 'the text as it was')
    },
})
