// SPDX-License-Identifier: AGPL-3.0-only
// ==============================================================================
// Stream `comments` (mission 4): comments across a share, and the redesign
// ==============================================================================
//
// The stream's one matrix (docs/agent-2026-10-26/m4-comments.md). Every
// reproduction and every verification is a scenario here, both browsers,
// both sides of a share where one is involved.
//
// Item 1, a comment does not reach the other peer:
// - `c1-host-comments-peer-sees-<rights>`: the host selects a word and
//   comments (⌘⌥M, typed, ⌘↵); the peer's note marks it, and the thread
//   opens there from its mark.
// - `c1-peer-comments-host-sees-<rights>`: the same from the peer, under an
//   edit grant and a comment grant.
// - `c1-reader-cannot-comment`: a read grant offers no way to comment, and
//   nothing written reaches the host.
// - `c1-not-live-comment-replicates`: a comment made while the note is not
//   live (a file write) reaches the other side by the share's sync.
//
// Item 2, the redesign after study 01 "In the line":
// - `c2-open-by-tag-and-escape`: the demo's test.md; the tag at the end of
//   the commented words opens the thread in a card under them; Escape in
//   the note closes it, the caret where it was; the tag again.
// - `c2-alt-arrows-step`: two comments typed on the shared note; ⌥↓ and
//   ⌥↑ open each in turn, one at a time.
// - `c2-overlapping-comments`: two comments whose words overlap: each its
//   own tag, the overlap deeper, each tag opening its own thread.
// - `c2-unread-from-peer`: the peer comments; the host's tag is blue
//   until opened, the peer's own is not; the peer opens the thread from
//   its tag too.

import { idle, ready, markdownOf, sentence, sharedPair, waitFor, drawn, typeKeys, runCommand, clickOn, frames, openFile, fileOpen, shareNote, joinByToolbar, typeAt, pasteIntoNote, stateOf } from './lib.mjs'

// ------------------------------------------------------------------------------
// Reading
// ------------------------------------------------------------------------------

/** The comments the page's editor knows about the open note: each one's
 *  author, body and whether its text is found in the note. */
const commentsOf = (page) =>
    page.evaluate(() => (window.editor?.storage.comments?.comments?.() ?? []).map((c) => ({ id: c.id, author: c.author, body: c.body, found: !!c.target.range, replies: c.replies.length })))

/** The commented text drawn in the note (the decorations' text). */
const markedTextOf = (page) => page.evaluate(() => [...document.querySelectorAll('.ezco-mde-body .ezco-mde-comment')].map((el) => el.textContent).join(''))  // (a range is drawn in pieces: read together)

/** A comment on `page` whose body holds `words`. */
const hasComment = async (page, words) => (await commentsOf(page)).some((c) => c.body.includes(words))

// ------------------------------------------------------------------------------
// Acting
// ------------------------------------------------------------------------------

/** Select `word` in the note by a double click on it (the first match in
 *  the note's own text). */
async function selectWord(page, word) {
    // The joined note may still be arriving (its live start reads it in).
    await waitFor(page, async () => (await page.evaluate(() => window.editor.getText())).includes(word), 10_000, `"${word}" in the note`)
    await idle(page)
    const at = await page.evaluate((w) => {
        const body = document.querySelector('.ezco-mde-body')
        // The note's own text nodes, run together: a word may span several
        // (a commented range's first and last characters are pieces of
        // their own, m5 comments-3).
        const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
        const nodes = []
        let text = ''
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            // Not a widget's text (a caret's name); the note itself is not
            // editable for a reader, so only a widget inside it counts.
            const widget = node.parentElement.closest('[contenteditable="false"]')
            if (widget && widget !== body && body.contains(widget)) continue
            nodes.push({ node, at: text.length })
            text += node.textContent
        }
        const i = text.indexOf(w)
        if (i >= 0) {
            const find = (offset, end) => {
                const hit = nodes.findLast((n) => (end ? n.at < offset : n.at <= offset))
                return [hit.node, offset - hit.at]
            }
            const range = document.createRange()
            range.setStart(...find(i, false))
            range.setEnd(...find(i + w.length, true))
            range.startContainer.parentElement.scrollIntoView({ block: 'center' })
            const r = range.getBoundingClientRect()
            return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
        }
        return null
    }, word)
    if (!at) throw new Error(`no "${word}" in the note`)
    await page.mouse.dblclick(at.x, at.y)
    await drawn(page)
    const selected = await page.evaluate(() => document.getSelection()?.toString() ?? '')
    if (!selected.includes(word)) throw new Error(`the double click selected ${JSON.stringify(selected)}, not "${word}"`)
}

/** The comment key (⌘⌥M; Ctrl+Alt+M here) on the selection, the composer
 *  taking the focus, `text` typed, Ctrl+Enter. */
async function commentWithKey(page, text) {
    await page.keyboard.press('Control+Alt+KeyM')
    await waitFor(page, () => page.evaluate(() => !!document.activeElement?.closest('.ezco-mde-comment-input')), 5000, 'the comment composer to take the focus')
    await typeKeys(page, text)
    await page.keyboard.press('Control+Enter')
    await waitFor(page, () => page.evaluate(() => !document.activeElement?.closest('.ezco-mde-comment-input')), 5000, 'the composer to close on posting')
    await idle(page)
    // Posted, the comment's thread shows; put away as a person would
    // before going on (Escape, from the note).
    await waitFor(page, () => page.evaluate((w) => window.editor.storage.comments.comments().some((c) => c.body.includes(w)), text), 10_000, 'the comment posted')
    // And its thread shown (the editor opens a posted comment once a
    // reading has it: `state().comments.revealing` until then).
    await waitFor(page, async () => !(await stateOf(page))?.comments?.revealing, 5000, 'the posted thread to show')
    if (await page.evaluate(() => window.editor.storage.comments.open().length > 0)) {
        await page.keyboard.press('Escape')
        await waitFor(page, () => page.evaluate(() => window.editor.storage.comments.open().length === 0), 3000, 'the thread put away')
    }
}

const trimmedWord = (s) => s.trim().replace(/\.$/, '')

// ------------------------------------------------------------------------------
// Item 1
// ------------------------------------------------------------------------------

const item1 = []

for (const rights of ['edit', 'comment']) {
    item1.push({
        name: `c1-host-comments-peer-sees-${rights}`,
        tags: ['comments', 'share', 'accept'],
        async run(t) {
            const { host, peer } = await sharedPair(t, rights)
            t.step('the host selects "together" and comments')
            const words = trimmedWord(sentence('Host'))
            await selectWord(host, 'together')
            await commentWithKey(host, words)
            await t.within(host, () => hasComment(host, words), 5000, 'the host has its comment')
            await t.within(host, async () => (await markedTextOf(host)).includes('together'), 5000, 'the host marks "together"')
            await t.shots('host-commented')
            t.step('the peer shows it')
            await t.within(peer, () => hasComment(peer, words), 10_000, 'the peer knows the host’s comment')
            await t.within(peer, async () => (await markedTextOf(peer)).includes('together'), 10_000, 'the peer marks "together"')
            t.step('the peer opens the thread from its tag')
            await clickOn(peer, (await tagOf(peer, words)).tag)
            await t.within(peer, async () => (await cardsOf(peer)).some((c) => c.text.includes(words)), 3000, 'the host’s thread on the peer')
            await t.shots('peer-sees')
        },
    })
    item1.push({
        name: `c1-peer-comments-host-sees-${rights}`,
        tags: ['comments', 'share', 'accept'],
        async run(t) {
            const { host, peer } = await sharedPair(t, rights)
            t.step('the peer selects "together" and comments')
            const words = trimmedWord(sentence('Peer'))
            await selectWord(peer, 'together')
            await commentWithKey(peer, words)
            await t.within(peer, () => hasComment(peer, words), 5000, 'the peer has its comment')
            await t.within(peer, async () => (await markedTextOf(peer)).includes('together'), 5000, 'the peer marks "together"')
            await t.shots('peer-commented')
            t.step('the host shows it')
            await t.within(host, () => hasComment(host, words), 10_000, 'the host knows the peer’s comment')
            await t.within(host, async () => (await markedTextOf(host)).includes('together'), 10_000, 'the host marks "together"')
            t.step('the host opens the thread from its tag')
            await clickOn(host, (await tagOf(host, words)).tag)
            await t.within(host, async () => (await cardsOf(host)).some((c) => c.text.includes(words)), 3000, 'the peer’s thread on the host')
            await t.shots('host-sees')
        },
    })
}


item1.push({
    name: 'c1-reader-cannot-comment',
    tags: ['comments', 'share', 'accept'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'read')
        t.step('the reader selects "together" and presses the comment key')
        await selectWord(peer, 'together')
        await peer.keyboard.press('Control+Alt+KeyM')
        await drawn(peer)
        t.expect(!(await peer.evaluate(() => !!document.querySelector('.ezco-mde-comment-input'))), 'no composer opens for a reader')
        t.eq(await peer.evaluate(() => window.editor.storage.comments.author()), null, 'a reader writes as nobody')
        // (The selection menu asks the same `author()` before it offers
        // Comment: selection-menu.ts.)
        await t.settled([host, peer])
        t.eq((await commentsOf(host)).length, 0, 'the host has no comment from the reader')
        t.eq(await peer.evaluate(() => window.editor.storage.persistence.options.fs.exists('comments/sharing')), false, 'nothing written in the reader’s copy of the share')
        await t.shots('reader')
    },
})

item1.push({
    // Not live (the peer stopped editing live): a comment is a file write,
    // and the share's sync carries it, both ways.
    name: 'c1-not-live-comment-replicates',
    tags: ['comments', 'share', 'accept'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'comment')
        t.step('the peer stops editing live')
        await waitFor(peer, () => peer.evaluate(() => !!window.editor.storage.liveSession?.live), 10_000, 'the peer live first')
        await runCommand(peer, 'Stop editing live')
        await waitFor(peer, () => peer.evaluate(() => !window.editor.storage.liveSession?.live), 10_000, 'the peer not live')
        await idle(peer)
        t.step('the peer comments, not live')
        const words = trimmedWord(sentence('Offline'))
        await selectWord(peer, 'together')
        await commentWithKey(peer, words)
        await t.within(peer, () => hasComment(peer, words), 5000, 'the peer has its comment')
        await t.within(host, () => hasComment(host, words), 10_000, 'the host gets the comment by the share’s sync')
        await t.within(host, async () => (await markedTextOf(host)).includes('together'), 10_000, 'the host marks "together"')
        t.step('the host comments; the peer, not live, gets it')
        const back = trimmedWord(sentence('Host'))
        await selectWord(host, 'Share')
        await commentWithKey(host, back)
        await t.within(peer, () => hasComment(peer, back), 10_000, 'the peer gets the host’s comment by the share’s sync')
        await t.within(peer, async () => (await markedTextOf(peer)).includes('Share'), 10_000, 'the peer marks "Share"')
        await t.shots('not-live')
    },
})

// ------------------------------------------------------------------------------
// Item 2
// ------------------------------------------------------------------------------

/** The tags in the note: their comments, classes and boxes. */
const tagsOf = (page) =>
    page.evaluate(() =>
        [...document.querySelectorAll('.ezco-mde-body .ezco-mde-comment-tag')].map((tag) => {
            const r = tag.getBoundingClientRect()
            return { ids: JSON.parse(tag.dataset.comments ?? '[]'), cls: tag.className, open: tag.classList.contains('is-open'), unread: tag.classList.contains('is-unread'), box: { left: r.left, top: r.top, right: r.right, bottom: r.bottom } }
        }),
    )

/** The tag whose comment's body holds `words` (a locator). */
async function tagOf(page, words) {
    const id = await waitFor(page, () => page.evaluate((w) => (window.editor.storage.comments.comments().find((c) => c.body.includes(w)) ?? {}).id ?? null, words), 10_000, `a comment saying "${words}"`)
    const index = await waitFor(page, () => page.evaluate((cid) => {
        const all = [...document.querySelectorAll('.ezco-mde-body .ezco-mde-comment-tag')]
        const i = all.findIndex((tag) => JSON.parse(tag.dataset.comments ?? '[]').includes(cid))
        return i < 0 ? null : String(i)
    }, id), 10_000, `the tag of "${words}"`)
    return { id, tag: page.locator('.ezco-mde-body .ezco-mde-comment-tag').nth(Number(index)) }
}

/** The thread cards shown (not hidden) and their boxes. */
const cardsOf = (page) =>
    page.evaluate(() =>
        [...document.querySelectorAll('.ezco-mde-comment-margin:not([hidden]) .ezco-mde-comment-card')].filter((c) => !c.hidden && c.getBoundingClientRect().height > 0).map((c) => {
            const r = c.getBoundingClientRect()
            return { id: c.dataset.comment, text: c.textContent, box: { left: r.left, top: r.top, right: r.right, bottom: r.bottom } }
        }),
    )

const stateOfComments = (page) => page.evaluate(() => ({ active: window.editor.storage.comments.active(), open: window.editor.storage.comments.open(), spotlit: window.editor.view.dom.classList.contains('is-spotlit') }))

/** Where the last line of comment `id`'s words ends on screen. */
const rangeEnd = (page, id) =>
    page.evaluate((cid) => {
        const c = window.editor.storage.comments.comments().find((x) => x.id === cid)
        const end = window.editor.view.coordsAtPos(c.target.range.to, -1)
        return { right: end.right, bottom: end.bottom, top: end.top }
    }, id)

const item2 = [
    {
        name: 'c2-open-by-tag-and-escape',
        tags: ['comments', 'accept'],
        async run(t) {
            const page = await t.side('reader', '')
            await waitFor(page, () => page.evaluate(() => window.editor.storage.comments.comments().length > 0), 15_000, 'the demo’s comments')
            t.step('the tag at the end of "travels with the file"')
            const { id, tag } = await tagOf(page, 'Even to tools')
            await tag.scrollIntoViewIfNeeded()
            await frames(page)
            const end = await rangeEnd(page, id)
            const before = (await tagsOf(page)).find((x) => x.ids.includes(id))
            t.expect(Math.abs(before.box.top - end.top) < 16, 'the tag on the range’s last line')
            t.expect(before.box.left >= end.right - 40 && before.box.left <= end.right + 12, 'the tag right after the words')
            t.expect(!before.open, 'nothing open at rest')
            t.eq((await cardsOf(page)).length, 0, 'no card at rest')
            await t.shot(page, 'rest')
            t.step('a press on the tag opens the thread under the words')
            await clickOn(page, tag)
            await t.within(page, async () => (await cardsOf(page)).length === 1, 3000, 'one card open')
            // (Measured once the note stands still: it may scroll to show
            // the whole card; the card and the words in one reading.)
            let last = ''
            const still = await waitFor(page, async () => {
                const now = JSON.stringify([await cardsOf(page), await rangeEnd(page, id)])
                const same = now === last
                last = now
                return same ? JSON.parse(now) : null
            }, 5000, 'the note to stand still')
            const [[card], under] = still
            t.expect(card.text.includes('Even to tools'), 'the card holds the comment')
            t.expect(card.box.top >= under.bottom - 1 && card.box.top - under.bottom < 30, `the card right under the range’s last line (${card.box.top} vs ${under.bottom})`)
            const s = await stateOfComments(page)
            t.expect(s.spotlit && s.active === id, 'the thread looked at, the note receding')
            t.expect((await tagsOf(page)).find((x) => x.ids.includes(id)).open, 'the tag in ink, open')
            await t.shot(page, 'open')
            t.step('Escape in the note closes it, the caret where it was')
            await page.locator('.ezco-mde-body h1').first().click().catch(() => {})
            // (A click elsewhere closes it too: open it again first.)
            await t.within(page, async () => (await cardsOf(page)).length === 0, 3000, 'a click elsewhere closes it')
            await clickOn(page, (await tagOf(page, 'Even to tools')).tag)
            await t.within(page, async () => (await cardsOf(page)).length === 1, 3000, 'open again')
            // (The note holds the focus from the click on the heading: a
            // press on a tag keeps it there.)
            const caret = await page.evaluate(() => window.editor.state.selection.head)
            await page.keyboard.press('Escape')
            await t.within(page, async () => (await cardsOf(page)).length === 0, 3000, 'Escape closes the card')
            t.eq(await page.evaluate(() => window.editor.state.selection.head), caret, 'the caret where it was')
            t.expect(!(await stateOfComments(page)).spotlit, 'the note back to full ink')
            await t.shot(page, 'closed')
        },
    },
]

/** Two comments on the shared note, typed by `page`: on `a` and on `b`. */
async function twoComments(page, a, b) {
    const one = trimmedWord(sentence('One'))
    await selectWord(page, a)
    await commentWithKey(page, one)
    const two = trimmedWord(sentence('Two'))
    await selectWord(page, b)
    await commentWithKey(page, two)
    await waitFor(page, async () => (await hasComment(page, one)) && (await hasComment(page, two)), 10_000, 'both comments')
    return { one, two }
}

item2.push({
    name: 'c2-alt-arrows-step',
    tags: ['comments', 'accept'],
    async run(t) {
        const page = await t.host()
        t.step('two comments on the note')
        const { one, two } = await twoComments(page, 'Share', 'together')
        const ids = await page.evaluate(() => window.editor.storage.comments.comments().filter((c) => c.target.range).sort((x, y) => x.target.range.from - y.target.range.from).map((c) => c.id))
        t.eq(ids.length, 2, 'two threads in the note')
        t.step('⌥↓ from the note’s start opens the first, then the second')
        await page.keyboard.press('Control+Home')
        await drawn(page)
        await page.keyboard.press('Alt+ArrowDown')
        await t.within(page, async () => (await stateOfComments(page)).active === ids[0], 3000, '⌥↓: the first')
        t.expect((await cardsOf(page)).some((c) => c.text.includes(one)), 'the first’s card shows')
        await page.keyboard.press('Alt+ArrowDown')
        await t.within(page, async () => (await stateOfComments(page)).active === ids[1], 3000, '⌥↓: the second')
        await t.within(page, async () => {
            const cards = await cardsOf(page)
            return cards.length === 1 && cards[0].text.includes(two)
        }, 3000, 'only the second’s card')
        await t.shot(page, 'second')
        await page.keyboard.press('Alt+ArrowUp')
        await t.within(page, async () => (await stateOfComments(page)).active === ids[0], 3000, '⌥↑: back to the first')
        await page.keyboard.press('Escape')
        await t.within(page, async () => (await cardsOf(page)).length === 0, 3000, 'Escape closes')
    },
})

item2.push({
    name: 'c2-overlapping-comments',
    tags: ['comments', 'accept'],
    async run(t) {
        const page = await t.host()
        t.step('a comment on "Edit together", then one on "together"')
        await selectWord(page, 'Edit')
        await page.keyboard.press('Shift+Control+ArrowRight')
        await page.keyboard.press('Shift+Control+ArrowRight')
        await drawn(page)
        const sel = await page.evaluate(() => document.getSelection()?.toString() ?? '')
        t.expect(sel.includes('Edit') && sel.includes('together'), `"Edit together" selected (${JSON.stringify(sel)})`)
        const wide = trimmedWord(sentence('Wide'))
        await commentWithKey(page, wide)
        await selectWord(page, 'together')
        const narrow = trimmedWord(sentence('Narrow'))
        await commentWithKey(page, narrow)
        await waitFor(page, async () => (await hasComment(page, wide)) && (await hasComment(page, narrow)), 10_000, 'both comments')
        t.step('two tags, the overlap marked deeper')
        const tags = await tagsOf(page)
        t.eq(tags.length, 2, 'one tag per range end')
        t.expect(await page.evaluate(() => !!document.querySelector('.ezco-mde-body .ezco-mde-comment-stack')), 'the overlap drawn deeper')
        await t.shot(page, 'two-tags')
        t.step('each tag opens its own thread')
        for (const words of [wide, narrow]) {
            const { id, tag } = await tagOf(page, words)
            await clickOn(page, tag)
            await t.within(page, async () => (await stateOfComments(page)).active === id, 3000, `the tag of "${words}" opens it`)
            await t.within(page, async () => (await cardsOf(page)).some((c) => c.text.includes(words)), 3000, `its card shows "${words}"`)
            await t.shot(page, `open-${words === wide ? 'wide' : 'narrow'}`)
            await clickOn(page, (await tagOf(page, words)).tag)
            await t.within(page, async () => (await cardsOf(page)).length === 0, 3000, 'its tag again closes it')
        }
    },
})

item2.push({
    name: 'c2-unread-from-peer',
    tags: ['comments', 'share', 'accept'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'comment')
        t.step('the peer comments on "together"')
        const words = trimmedWord(sentence('Peer'))
        await selectWord(peer, 'together')
        await commentWithKey(peer, words)
        t.step('the host’s tag is blue; the peer’s own is not')
        const onHost = await tagOf(host, words)
        await t.within(host, async () => (await tagsOf(host)).some((x) => x.ids.includes(onHost.id) && x.unread), 5000, 'the host’s tag unread')
        const color = await host.evaluate((id) => {
            const tag = [...document.querySelectorAll('.ezco-mde-comment-tag')].find((x) => JSON.parse(x.dataset.comments).includes(id))
            const probe = document.createElement('span')
            probe.style.color = 'var(--ezco-mde-comment-unread)'
            document.body.append(probe)
            const want = getComputedStyle(probe).color
            probe.remove()
            return [getComputedStyle(tag).color, want]
        }, onHost.id)
        t.eq(color[0], color[1], 'the unread tag in the unread colour')
        const onPeer = await tagOf(peer, words)
        t.expect(!(await tagsOf(peer)).find((x) => x.ids.includes(onPeer.id)).unread, 'the peer’s own comment is not unread to it')
        await t.shots('unread')
        t.step('the host opens it: read')
        await clickOn(host, onHost.tag)
        await t.within(host, async () => (await cardsOf(host)).some((c) => c.text.includes(words)), 3000, 'the host reads the peer’s thread')
        await clickOn(host, (await tagOf(host, words)).tag)
        await t.within(host, async () => (await cardsOf(host)).length === 0, 3000, 'closed')
        await t.within(host, async () => !(await tagsOf(host)).find((x) => x.ids.includes(onHost.id)).unread, 3000, 'no longer unread')
        t.step('the peer opens the thread from its tag too')
        await clickOn(peer, (await tagOf(peer, words)).tag)
        await t.within(peer, async () => (await cardsOf(peer)).some((c) => c.text.includes(words)), 3000, 'the peer’s card')
        await t.shots('read')
    },
})

// ------------------------------------------------------------------------------
// Critic cases (m4 critic)
// ------------------------------------------------------------------------------

item1.push({
    // A share of `sharing.md` covers `comments/sharing/` as a prefix
    // (`commentFolderOf`), which is also where the comments on any note in
    // a folder `sharing/` live (`comments/sharing/secret/` for
    // `sharing/secret.md`). Now that the host's comments go through the
    // vault's log, the share follows them: a comment on a note that was
    // never shared reaches the peer. Expected: nothing of
    // `sharing/secret.md`'s comments in the peer's copy of the share.
    name: 'c1-critic-unshared-note-comment-stays-home',
    tags: ['comments', 'share', 'accept', 'critic'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        t.step('the host writes a note in a folder named like the shared note, and comments on it')
        await host.evaluate(async () => {
            const fs = window.editor.storage.share.options.vault.fs
            if (!(await fs.exists('sharing'))) await fs.mkdir('sharing', { recursive: true })
            await fs.writeFile('sharing/secret.md', '# Secret\n\nThe launch date is classified.\n')
        })
        await openFile(host, 'secret')
        await fileOpen(host, 'sharing/secret.md')
        const secret = trimmedWord(sentence('Secret'))
        await selectWord(host, 'classified')
        await commentWithKey(host, secret)
        t.step('then a comment on the shared note, which the peer gets (the sync ran past the first)')
        await openFile(host, 'sharing')
        await fileOpen(host, 'sharing.md')
        const open = trimmedWord(sentence('Open'))
        await selectWord(host, 'together')
        await commentWithKey(host, open)
        await t.within(peer, () => hasComment(peer, open), 10_000, 'the peer gets the shared note’s comment')
        await t.settled([host, peer])
        const leaked = await peer.evaluate(async () => {
            const store = window.editor.storage.share.state.share.store
            const out = []
            const walk = async (dir) => {
                for (const [name, type] of await store.readDir(dir).catch(() => [])) {
                    const path = `${dir}/${name}`
                    if (type === 2 || type === 'directory') await walk(path)
                    else out.push(path)
                }
            }
            await walk('comments')
            return out.filter((p) => p.includes('secret'))
        })
        t.eq(leaked, [], 'no comment on the unshared note in the peer’s copy')
    },
})

item2.push({
    // The reference: "Escape closes whichever card is open without
    // changing the selection, so you can read a comment and keep typing".
    // After posting, the thread shows and the note has the focus; Escape
    // must put it away and it must stay away. Seen failing in Firefox
    // (the builder's `commentWithKey` timing out on "the thread put away"
    // in 3 of 4 Firefox runs of the matrix): the card stays, or comes
    // back once a later read of the index lands with the selection still
    // on the words (`exactly(comments, tr.selection)` in comments.ts).
    name: 'c2-critic-escape-after-posting-stays-closed',
    tags: ['comments', 'accept', 'critic'],
    async run(t) {
        const page = await t.host()
        for (const word of ['Share', 'together', 'palette']) {
            t.step(`a comment on "${word}", posted, then Escape`)
            await selectWord(page, word)
            await page.keyboard.press('Control+Alt+KeyM')
            await waitFor(page, () => page.evaluate(() => !!document.activeElement?.closest('.ezco-mde-comment-input')), 5000, 'the composer')
            const words = trimmedWord(sentence(word))
            await typeKeys(page, words)
            await page.keyboard.press('Control+Enter')
            await waitFor(page, () => page.evaluate((w) => window.editor.storage.comments.comments().some((c) => c.body.includes(w)), words), 10_000, 'the comment posted')
            // As a person would: Escape as soon as the thread shows (no
            // wait for the index's later reads).
            await waitFor(page, () => page.evaluate(() => window.editor.storage.comments.open().length > 0), 5000, 'the posted thread shown')
            const where = await page.evaluate(() => ({ inNote: window.editor.view.dom.contains(document.activeElement), open: window.editor.storage.comments.open().length }))
            t.expect(where.inNote, `the note has the focus after posting (${JSON.stringify(where)})`)
            await page.keyboard.press('Escape')
            await t.settled([page])
            await frames(page)
            t.eq(await page.evaluate(() => window.editor.storage.comments.open().length), 0, `Escape put the "${word}" thread away and it stayed away`)
            await page.keyboard.press('ArrowRight')
        }
    },
})

item2.push({
    // With the gutter mark gone and the panel off by default, a tag is the
    // only sign of a comment. A comment whose words were deleted (or one on
    // the whole note) has no range, so no tag: nothing on the page says it
    // exists or leads to it. Before mission 4 the panel stood beside the
    // note by default and listed it. Expected: some way to it shows (a
    // tag, a card, a count) without knowing ⌘⇧M.
    name: 'c2-critic-orphaned-comment-reachable',
    tags: ['comments', 'accept', 'critic'],
    async run(t) {
        const page = await t.side('reader', '')
        await waitFor(page, () => page.evaluate(() => window.editor.storage.comments.comments().length > 0), 15_000, 'the demo’s comments')
        t.step('the commented words "travels with the file" selected and deleted')
        await selectWord(page, 'travels')
        for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+Control+ArrowRight')
        await drawn(page)
        const sel = await page.evaluate(() => document.getSelection()?.toString() ?? '')
        t.expect(sel.includes('travels') && sel.includes('file'), `the words selected (${JSON.stringify(sel)})`)
        await page.keyboard.press('Backspace')
        await waitFor(page, () => page.evaluate(() => window.editor.storage.comments.comments().some((c) => c.body.includes('Even to tools') && !c.target.range)), 10_000, 'the comment without its words')
        await t.settled([page])
        // (Deleted with the selection on them, its card shows "no longer
        // in the note" for now; put away, as a person reading on would.)
        await page.keyboard.press('Escape')
        await waitFor(page, () => page.evaluate(() => window.editor.storage.comments.open().length === 0 && !window.editor.storage.comments.active()), 3000, 'the card put away')
        await t.settled([page])
        const shown = await page.evaluate(() => ({
            tags: document.querySelectorAll('.ezco-mde-comment-tag').length,
            cards: [...document.querySelectorAll('.ezco-mde-comment-card')].filter((c) => c.getBoundingClientRect().height > 0).length,
            panel: [...document.querySelectorAll('.ezco-mde-comments')].some((p) => p.getBoundingClientRect().width > 0),
        }))
        await t.shot(page, 'orphaned')
        t.expect(shown.tags + shown.cards > 0 || shown.panel, `something on the page leads to the comment (${JSON.stringify(shown)})`)
        t.step('the note’s tag (its first line) opens it, saying its words are gone')
        await clickOn(page, (await tagOf(page, 'Even to tools')).tag)
        await t.within(page, async () => (await cardsOf(page)).some((c) => c.text.includes('Even to tools') && c.text.includes('no longer in the note')), 3000, 'its card, saying its words are gone')
        await t.shot(page, 'orphan-open')
    },
})

// ------------------------------------------------------------------------------
// What a share carries besides the note (item 1's attachments), and what it
// does not yet (open)
// ------------------------------------------------------------------------------

/** Whether the page's open files (the share's store on a joiner) hold `path`. */
const storeHas = (page, path) => page.evaluate((p) => window.editor.storage.persistence.options.fs.exists(p), path)
/** A new line after the note's last words, and `![[test]]` pasted there
 *  (a real paste; the editor reads it as Markdown): an embed of the
 *  demo's test.md. */
async function embedTest(page) {
    await typeAt(page, lastParagraph(page), '')
    await page.keyboard.press('Enter')
    await pasteIntoNote(page, '![[test]]')
    await idle(page)
}
const lastParagraph = (page) => page.locator('.ezco-mde-body p').filter({ hasText: /\S/ }).last()

item1.push({
    // An embed in the note when it is shared: the embedded file travels
    // with the share (the vault's closure), and the peer shows it.
    name: 'c1-attachment-at-share-time',
    tags: ['comments', 'share', 'accept'],
    async run(t) {
        const host = await t.host()
        const peer = await t.peer()
        t.step('the host embeds test.md in its note, then shares it')
        await embedTest(host)
        t.expect((await host.evaluate(() => window.editor.storage.markdown.getMarkdown())).includes('![[test]]'), 'the embed in the host’s note')
        const link = await shareNote(host, 'edit')
        await host.keyboard.press('Escape')
        await joinByToolbar(peer, link)
        await t.within(peer, () => storeHas(peer, 'test.md'), 10_000, 'the embedded note in the peer’s copy of the share')
        await t.shots('embedded')
    },
})

item1.push({
    name: 'c1-open-attachment-added-after-sharing',
    tags: ['comments', 'share', 'accept'],
    open: 'a share’s paths are fixed in its signed metadata when it is made: a file embedded later is not covered and never replicates (extending them needs the admin to re-sign the metadata; vault decision, m4-comments.md)',
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        t.step('the host embeds test.md after sharing')
        await embedTest(host)
        await t.settled([host, peer])
        await t.within(peer, () => storeHas(peer, 'test.md'), 10_000, 'the note embedded after sharing in the peer’s copy')
    },
})

item1.push({
    name: 'c1-open-resolve-crosses-share',
    tags: ['comments', 'share', 'accept'],
    open: 'reactions, and so a ✅ resolving a comment, live under .vault/state/<identity>/, a hidden path no share replicates: a resolve stays on the replica that made it (a joiner is offered none for that reason; vault decision, m4-comments.md)',
    async run(t) {
        const { host, peer } = await sharedPair(t, 'comment')
        const words = trimmedWord(sentence('Peer'))
        await selectWord(peer, 'together')
        await commentWithKey(peer, words)
        t.step('the host resolves the peer’s comment')
        const { id, tag } = await tagOf(host, words)
        await clickOn(host, tag)
        await t.within(host, async () => (await cardsOf(host)).length === 1, 3000, 'the host’s card')
        // (From the card's menu: the Resolve button is gone, m4 comments-2.)
        await clickOn(host, host.locator('.ezco-mde-comment-card .ezco-mde-comment-bubble.is-anchor .ezco-mde-comment-menu-button').first())
        await clickOn(host, host.locator('.ezco-mde-comment-menu [role^="menuitem"]', { hasText: 'Resolve' }).first())
        await t.within(host, () => host.evaluate((cid) => window.editor.storage.comments.comments().find((c) => c.id === cid)?.resolved === true, id), 5000, 'resolved on the host')
        await t.within(peer, async () => (await tagsOf(peer)).some((x) => x.ids.length && /is-resolved/.test(x.cls)), 10_000, 'resolved on the peer too')
    },
})


// ------------------------------------------------------------------------------
// Acceptance pass (m4-accept, 2026-11-04): the items verbatim, as the
// maintainer, and at most three neighbours each (`accept-cm-`)
// ------------------------------------------------------------------------------

const accept = []

/** The visible cards' boxes, the commented words' text right edge, and
 *  whether the panel beside the note is out. */
const layoutOf = (page, id = null) =>
    page.evaluate((cid) => {
        const cards = [...document.querySelectorAll('.ezco-mde-comment-card')].filter((c) => !c.hidden && c.getBoundingClientRect().height > 0).map((c) => {
            const r = c.getBoundingClientRect()
            return { text: c.textContent, inMargin: !!c.closest('.ezco-mde-comment-margin'), left: r.left, top: r.top, right: r.right, bottom: r.bottom }
        })
        const p = document.querySelector('.ezco-mde-body > p')
        const text = p ? p.getBoundingClientRect() : null
        const panel = [...document.querySelectorAll('.ezco-mde-comments, .ezco-mde-comment-margin')].map((x) => x.getBoundingClientRect()).filter((r) => r.width > 0)
        const c = cid && window.editor.storage.comments.comments().find((x) => x.id === cid)
        const under = c?.target.range ? window.editor.view.coordsAtPos(c.target.range.to, -1) : null
        return { cards, under: under && { top: under.top, bottom: under.bottom, right: under.right }, textLeft: text?.left ?? 0, textRight: text?.right ?? 0, panel: panel.map((r) => ({ left: r.left, width: r.width })) }
    }, id)

/** The demo's own comment ("Even to tools…" on "travels with the file"):
 *  its tag scrolled into view. */
async function demoComment(page) {
    await waitFor(page, () => page.evaluate(() => window.editor.storage.comments.comments().length > 0), 15_000, 'the demo’s comments')
    const found = await tagOf(page, 'Even to tools')
    await found.tag.scrollIntoViewIfNeeded()
    await page.evaluate(() => document.querySelector('.ezco-mde-comment-tag')?.scrollIntoView({ block: 'center' }))
    await drawn(page)
    return found
}

/** Wait until the open card and the words stand still (the note may
 *  scroll to show the card), and return the layout. */
async function stillLayout(page, id = null) {
    let last = ''
    return waitFor(page, async () => {
        const now = JSON.stringify(await layoutOf(page, id))
        const same = now === last
        last = now
        return same ? JSON.parse(now) : null
    }, 5000, 'the note to stand still')
}

// --- Item 1: the comment reaches the other peer's pane ----------------------

accept.push({
    name: 'accept-cm-1-live-comment-renders-on-peer',
    tags: ['comments', 'share', 'accept'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        t.step('the host comments on "together" (double click, ⌘⌥M, typed, ⌘↵)')
        const words = trimmedWord(sentence('Host'))
        await selectWord(host, 'together')
        await commentWithKey(host, words)
        t.step('the peer’s pane draws the decoration: amber words and a tag')
        await t.within(peer, async () => (await markedTextOf(peer)).includes('together'), 10_000, 'the peer marks "together"')
        await t.within(peer, async () => (await tagsOf(peer)).length > 0, 10_000, 'a tag on the peer')
        await t.shots('host-commented')
        t.step('the peer’s tag opens the host’s thread')
        await clickOn(peer, (await tagOf(peer, words)).tag)
        await t.within(peer, async () => (await cardsOf(peer)).some((c) => c.text.includes(words)), 3000, 'the host’s thread on the peer')
        await t.shot(peer, 'peer-open')
        await peer.keyboard.press('Escape')
        t.step('the peer comments back on "Share"; the host draws it, unread (blue)')
        const back = trimmedWord(sentence('Peer'))
        await selectWord(peer, 'Share')
        await commentWithKey(peer, back)
        await t.within(host, async () => (await markedTextOf(host)).includes('Share'), 10_000, 'the host marks "Share"')
        const onHost = await tagOf(host, back)
        await t.within(host, async () => (await tagsOf(host)).some((x) => x.ids.includes(onHost.id) && x.unread), 5000, 'the host’s tag of the peer’s comment unread')
        await t.shots('peer-commented')
    },
})

accept.push({
    // The item's second half: an attachment (here an embedded note) put in
    // the shared note while it is shared, as a person would add a picture.
    name: 'accept-cm-1-attachment-added-while-shared-renders-on-peer',
    tags: ['comments', 'share', 'accept'],
    open: 'a share’s paths are signed into its metadata when it is made: a file embedded later is in none of them and never replicates (extending a share: the admin re-signs the metadata with the new path, and every replica takes the newer metadata; a question for the maintainer, m4-comments.md)',
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        t.step('the host pastes ![[test]] on a new line of the shared note')
        await embedTest(host)
        await t.within(peer, async () => (await markdownOf(peer)).includes('![[test]]'), 10_000, 'the embed’s text on the peer')
        await t.settled([host, peer])
        t.step('the peer draws the embedded note’s content')
        await t.within(peer, () => storeHas(peer, 'test.md'), 10_000, 'test.md in the peer’s copy of the share')
        await t.within(peer, () => peer.evaluate(() => (document.querySelector('.ezco-mde-body')?.textContent ?? '').includes('This editor supports')), 10_000, 'the embedded note’s words drawn on the peer')
        await t.shots('embedded')
    },
})

// Neighbours of item 1 (three): a reply, a reaction, a reload.

accept.push({
    name: 'accept-cm-1n-reply-crosses',
    tags: ['comments', 'share', 'accept'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'comment')
        const words = trimmedWord(sentence('Host'))
        await selectWord(host, 'together')
        await commentWithKey(host, words)
        t.step('the peer opens the host’s thread and replies')
        await clickOn(peer, (await tagOf(peer, words)).tag)
        await t.within(peer, async () => (await cardsOf(peer)).length === 1, 3000, 'the card on the peer')
        await clickOn(peer, peer.locator('.ezco-mde-comment-reply-field').first())
        await waitFor(peer, () => peer.evaluate(() => !!document.activeElement?.closest('.ezco-mde-comment-input')), 5000, 'the reply composer')
        const reply = trimmedWord(sentence('Reply'))
        await typeKeys(peer, reply)
        await peer.keyboard.press('Control+Enter')
        await t.within(peer, async () => (await cardsOf(peer)).some((c) => c.text.includes(reply)), 5000, 'the reply drawn on the peer')
        await t.shot(peer, 'replied')
        t.step('the host has the reply under its comment')
        await t.within(host, () => host.evaluate((w) => window.editor.storage.comments.comments().some((c) => c.body.includes(w) && c.replies.length > 0), words), 10_000, 'the host’s comment has a reply')
        await clickOn(host, (await tagOf(host, words)).tag)
        await t.within(host, async () => (await cardsOf(host)).some((c) => c.text.includes(words)), 3000, 'the host’s card')
        await t.within(host, async () => (await cardsOf(host)).some((c) => c.text.includes(reply)), 5000, 'the peer’s reply in the host’s card')
        await t.shot(host, 'host-sees-reply')
    },
})

accept.push({
    name: 'accept-cm-1n-reaction-crosses',
    tags: ['comments', 'share', 'accept'],
    open: 'reactions live under .vault/state/<identity>/, a hidden path no share replicates, so a joiner is offered no React (it would stay on its side) and the host’s never reaches the peer (vault decision, m4-comments.md)',
    async run(t) {
        const { host, peer } = await sharedPair(t, 'comment')
        const words = trimmedWord(sentence('Host'))
        await selectWord(host, 'together')
        await commentWithKey(host, words)
        t.step('the peer reacts 🎉 to the host’s comment')
        await clickOn(peer, (await tagOf(peer, words)).tag)
        await t.within(peer, async () => (await cardsOf(peer)).length === 1, 3000, 'the card on the peer')
        const offered = (await peer.locator('.ezco-mde-comment-card .is-react').count()) > 0
        t.expect(offered, 'the peer (comment grant) is offered React')
        await t.shot(peer, 'peer-card')
        if (offered) {
            await clickOn(peer, peer.locator('.ezco-mde-comment-card .is-react').first())
            await clickOn(peer, peer.locator('.ezco-mde-emoji-cell[title="React 🎉"]').first())
            await t.within(peer, async () => (await cardsOf(peer)).some((c) => c.text.includes('🎉')), 3000, 'the reaction on the peer’s card')
            await t.settled([host, peer])
            await clickOn(host, (await tagOf(host, words)).tag)
            await t.within(host, async () => (await cardsOf(host)).some((c) => c.text.includes('🎉')), 10_000, 'the peer’s 🎉 on the host’s card')
        }
        t.step('the host reacts 🎉 to its own comment; the peer sees it')
        await peer.keyboard.press('Escape')
        if (!(await cardsOf(host)).length) await clickOn(host, (await tagOf(host, words)).tag)
        await t.within(host, async () => (await cardsOf(host)).length === 1, 3000, 'the host’s card')
        await clickOn(host, host.locator('.ezco-mde-comment-card .is-react').first())
        await clickOn(host, host.locator('.ezco-mde-emoji-cell[title="React 🎉"]').first())
        await t.within(host, async () => (await cardsOf(host)).some((c) => c.text.includes('🎉')), 3000, 'the reaction on the host’s card')
        await t.settled([host, peer])
        await clickOn(peer, (await tagOf(peer, words)).tag)
        await t.within(peer, async () => (await cardsOf(peer)).some((c) => c.text.includes('🎉')), 10_000, 'the host’s 🎉 on the peer’s card')
        await t.shots('reacted')
    },
})

accept.push({
    name: 'accept-cm-1n-peer-reload-keeps-comment',
    tags: ['comments', 'share', 'accept'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        const words = trimmedWord(sentence('Host'))
        await selectWord(host, 'together')
        await commentWithKey(host, words)
        await t.within(peer, async () => (await markedTextOf(peer)).includes('together'), 10_000, 'the peer marks "together"')
        t.step('the peer reloads its page')
        await peer.reload()
        await ready(peer, { withText: true })
        await t.within(peer, () => hasComment(peer, words), 15_000, 'the comment after the reload')
        await t.within(peer, async () => (await markedTextOf(peer)).includes('together'), 10_000, 'still marked after the reload')
        await t.shot(peer, 'reloaded')
    },
})

// --- Item 2: study 01's layout and interactions -------------------------------

for (const width of [1400, 1000]) {
    accept.push({
        // The comparison with study 01 (shots of rest, open, panel; run
        // with and without --dark for light and dark).
        name: `accept-cm-2-study-look-${width}`,
        tags: ['comments', 'accept'],
        async run(t) {
            const page = await t.side('reader', '')
            if (width !== 1400) await page.setViewportSize({ width, height: 900 })
            const { id, tag } = await demoComment(page)
            t.step('at rest: amber words, the tag right after them, no card')
            const rest = (await tagsOf(page)).find((x) => x.ids.includes(id))
            const end = await rangeEnd(page, id)
            t.expect(Math.abs(rest.box.top - end.top) < 16 && rest.box.left >= end.right - 40 && rest.box.left <= end.right + 12, `the tag right after the words (${JSON.stringify([rest.box, end])})`)
            t.eq((await cardsOf(page)).length, 0, 'no card at rest')
            await t.shot(page, 'rest')
            t.step('the tag opens the thread in a card under the last line, within the text column')
            await clickOn(page, tag)
            const open = await stillLayout(page, id)
            const under = open.under
            const [card] = open.cards
            t.expect(!!card, 'a card')
            if (card) {
                t.expect(card.top >= under.bottom - 1 && card.top - under.bottom < 30, `the card right under the last line (${card.top} vs ${under.bottom})`)
                t.expect(card.right <= open.textRight + 2, `the card within the text’s right edge (${card.right} vs ${open.textRight})`)
            }
            t.expect((await tagsOf(page)).find((x) => x.ids.includes(id)).open, 'the tag in ink')
            await t.shot(page, 'open')
            t.step('Escape closes')
            await page.keyboard.press('Escape')
            await t.within(page, async () => (await cardsOf(page)).length === 0, 3000, 'Escape closes the card')
            t.step('⌘⇧M: the panel’s margin cards, level with their text')
            await clickOn(page, page.locator('.ezco-mde-body p').filter({ hasText: 'Try editing' }).first())
            await page.keyboard.press('Control+Shift+KeyM')
            await t.within(page, async () => (await layoutOf(page)).cards.some((c) => c.inMargin), 5000, 'margin cards')
            const panel = await stillLayout(page, id)
            const m = panel.cards.find((c) => c.inMargin && c.text.includes('Even to tools'))
            const words = panel.under
            t.expect(!!m && Math.abs(m.top - words.top) < 60, `the margin card level with its words (${m?.top} vs ${words.top})`)
            t.expect(!!m && m.left >= panel.textRight - 2, `the margin card beside the text, not over it (${m?.left} vs ${panel.textRight})`)
            await t.shot(page, 'panel')
            await page.keyboard.press('Control+Shift+KeyM')
            await t.within(page, async () => !(await layoutOf(page)).cards.some((c) => c.inMargin), 5000, '⌘⇧M again puts the panel away')
        },
    })
}

accept.push({
    // The thread in the card married with our features: a reply typed in
    // Markdown, a reaction, then ⌥↓/⌥↑ and Escape.
    name: 'accept-cm-2-reply-markdown-react-keys',
    tags: ['comments', 'accept'],
    async run(t) {
        const page = await t.side('reader', '')
        const { id, tag } = await demoComment(page)
        await clickOn(page, tag)
        await t.within(page, async () => (await cardsOf(page)).length === 1, 3000, 'the card')
        t.step('Reply…, typed in Markdown, ⌘↵')
        await clickOn(page, page.locator('.ezco-mde-comment-reply-field').first())
        await waitFor(page, () => page.evaluate(() => !!document.activeElement?.closest('.ezco-mde-comment-input')), 5000, 'the reply composer')
        const tail = Math.random().toString(36).slice(2, 7)
        await typeKeys(page, `A **bold** reply with \`code\` ${tail}`)
        await t.shot(page, 'composing')
        await page.keyboard.press('Control+Enter')
        await t.within(page, async () => (await cardsOf(page)).some((c) => c.text.includes(tail)), 5000, 'the reply drawn')
        await t.within(page, () => page.evaluate((w) => [...document.querySelectorAll('.ezco-mde-comment-card .ezco-mde-comment-message')].some((m) => m.textContent.includes(w) && m.querySelector('strong')?.textContent === 'bold' && !!m.querySelector('code')), tail), 5000, 'the reply drawn with bold and code')
        await t.shot(page, 'replied')
        t.step('React 🎉 on the comment')
        await clickOn(page, page.locator('.ezco-mde-comment-card .is-anchor .is-react').first())
        await clickOn(page, page.locator('.ezco-mde-emoji-cell[title="React 🎉"]').first())
        await t.within(page, async () => (await cardsOf(page)).some((c) => c.text.includes('🎉')), 3000, 'the reaction on the card')
        await t.shot(page, 'reacted')
        t.log('the focus after reacting:', await page.evaluate(() => { const a = document.activeElement; return a ? `${a.tagName}.${a.className}` : null }))
        t.step('Escape, then ⌥↓ from the note’s start opens it, ⌥↑ stays one at a time')
        // (The reactions grid is a popup: Escape closes it first.)
        await page.keyboard.press('Escape')
        await t.within(page, () => page.evaluate(() => !document.querySelector('.ezco-mde-reaction-grid')), 3000, 'Escape closes the reactions grid')
        await t.shot(page, 'after-first-escape')
        if ((await cardsOf(page)).length) await page.keyboard.press('Escape')
        await t.within(page, async () => (await cardsOf(page)).length === 0, 3000, 'Escape closes the card')
        await t.shot(page, 'after-second-escape')
        t.step('⌥↓ from the note’s start opens it')
        await page.keyboard.press('Control+Home')
        await drawn(page)
        await page.keyboard.press('Alt+ArrowDown')
        await t.within(page, async () => (await stateOfComments(page)).active === id, 3000, '⌥↓ opens the comment')
        t.expect((await cardsOf(page)).length === 1, 'one card')
        await t.shot(page, 'alt-down')
        await page.keyboard.press('Escape')
        await t.within(page, async () => (await cardsOf(page)).length === 0, 3000, 'Escape closes')
        const visible = await page.evaluate(() => [...document.querySelectorAll('.ezco-mde-body > *')].some((el) => { const r = el.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight && el.textContent.trim() }))
        t.expect(visible, 'the note’s text in view after closing')
        await t.shot(page, 'end')
    },
})

// Neighbours of item 2 (three): a list item, a range over two paragraphs,
// a heading.

/** Comment on `word` and open its thread from the tag; return the layout. */
async function commentAndOpen(t, page, word, label) {
    const words = trimmedWord(sentence(label))
    await selectWord(page, word)
    await commentWithKey(page, words)
    const { id, tag } = await tagOf(page, words)
    const end = await rangeEnd(page, id)
    const box = (await tagsOf(page)).find((x) => x.ids.includes(id)).box
    t.expect(Math.abs(box.top - end.top) < 16 && box.left >= end.right - 40 && box.left <= end.right + 12, `the tag right after "${word}" (${JSON.stringify([box, end])})`)
    await clickOn(page, tag)
    const open = await stillLayout(page, id)
    const under = open.under
    const card = open.cards.find((c) => c.text.includes(words))
    t.expect(!!card && card.top >= under.bottom - 1 && card.top - under.bottom < 30, `the card under "${word}" (${card?.top} vs ${under.bottom})`)
    return { words, id }
}

accept.push({
    name: 'accept-cm-2n-list-item',
    tags: ['comments', 'accept'],
    async run(t) {
        const page = await t.host()
        t.step('a comment on "palette" in the numbered list')
        await commentAndOpen(t, page, 'palette', 'List')
        await t.shot(page, 'list-open')
    },
})

accept.push({
    name: 'accept-cm-2n-two-blocks',
    tags: ['comments', 'accept'],
    async run(t) {
        const page = await t.host()
        t.step('"Share" into the next list item selected (Shift+↓ ×3), commented')
        await selectWord(page, 'Share')
        for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+ArrowDown')
        await drawn(page)
        const sel = await page.evaluate(() => document.getSelection()?.toString() ?? '')
        t.expect(sel.includes('Open'), `the selection reaches the next item (${JSON.stringify(sel.slice(-40))})`)
        const words = trimmedWord(sentence('Span'))
        await commentWithKey(page, words)
        const { id, tag } = await tagOf(page, words)
        const range = await page.evaluate((cid) => window.editor.storage.comments.comments().find((c) => c.id === cid)?.target.range, id)
        const end = await rangeEnd(page, id)
        const box = (await tagsOf(page)).find((x) => x.ids.includes(id)).box
        t.expect(Math.abs(box.top - end.top) < 16, `the tag on the range’s last line (${JSON.stringify([box, end, range])})`)
        await clickOn(page, tag)
        const open = await stillLayout(page, id)
        const under = open.under
        const card = open.cards.find((c) => c.text.includes(words))
        t.expect(!!card && card.top >= under.bottom - 1 && card.top - under.bottom < 30, `the card under the last line (${card?.top} vs ${under.bottom})`)
        await t.shot(page, 'span-open')
    },
})

accept.push({
    name: 'accept-cm-2n-heading',
    tags: ['comments', 'accept'],
    async run(t) {
        const page = await t.host()
        t.step('a comment on "Sharing" in the heading')
        await commentAndOpen(t, page, 'Sharing', 'Heading')
        await t.shot(page, 'heading-open')
    },
})

export const scenarios = [...item1, ...item2, ...accept]

// Shared with `accept-comments-2.scenario.mjs` (the follow-up stream).
export { selectWord, commentWithKey, tagOf, tagsOf, cardsOf, demoComment, layoutOf, stillLayout, trimmedWord, hasComment }
