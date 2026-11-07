// SPDX-License-Identifier: AGPL-3.0-only
// ==============================================================================
// Stream `share-coverage` (mission 5): a share's coverage, evaluated when asked
// ==============================================================================
//
// The stream's one matrix (docs/agent-2026-10-26/m5-share-coverage.md). A
// share covers what its owner's own writes name, as they come to exist;
// a peer can never widen it. Both browsers, both sides.
//
// - `share-coverage-attachment-after-sharing-<rights>`: the host embeds
//   test.md, and then a picture written to its vault, in the live shared
//   note; the peer's copy of the share gets both and draws them.
// - `share-coverage-contributor-names-secret`: an edit peer pastes an
//   embed of the host's unshared `secret.md` and a fence named after it:
//   the host's note shows the embed (its own file), the peer never gets
//   the file or its words, and the fence is a proposal on the host.
// - `share-coverage-suggestion-names-secret`: a commenter suggests the
//   same embed; held, nothing crosses; the host's ✓ is the owner's consent,
//   and then the file crosses.
// - `share-coverage-reaction-crosses-<who>`, `-resolve-crosses-<who>`: a
//   reaction and a resolution (✅) made on either side reach the other.
// - `share-coverage-two-shares-live-both`: the host shares its note twice
//   (this note; with the notes it links to), one holder of each: all three
//   live, each one's typing on the other two (the host's replica bridges).
// - `share-coverage-two-shares-commenter-on-b`: B's holder only comments:
//   its suggestion and its comment never reach A's holder.
// - `share-coverage-two-shares-sharer-away`: the host leaves the note: the
//   two holders' typing stays apart, and each status says the sharer is
//   away; back, both arrive.

import { idle, markdownOf, sentence, sharedPair, waitFor, typeKeys, clickOn, typeAt, pasteIntoNote, stateOf, suggestionBarsOf, runCommand, joinByToolbar, textOf, statusOf, openFile, fileOpen, slash, openPage, shareNote, drawn } from './lib.mjs'

// ------------------------------------------------------------------------------
// Reading and acting (as accept-comments does)
// ------------------------------------------------------------------------------

/** Whether the page's open files (the share's store on a joiner) hold `path`. */
const storeHas = (page, path) => page.evaluate((p) => window.editor.storage.persistence.options.fs.exists(p), path)
/** Every path in the page's open files that holds `needle`. */
const storeFiles = (page, needle) =>
    page.evaluate(async (n) => {
        const store = window.editor.storage.persistence.options.fs
        const out = []
        const walk = async (dir) => {
            for (const [name, type] of await store.readDir(dir).catch(() => [])) {
                const path = dir ? `${dir}/${name}` : name
                if (type === 2 || type === 'directory') await walk(path)
                else out.push(path)
            }
        }
        await walk('')
        return out.filter((p) => p.includes(n))
    }, needle)
const bodyText = (page) => page.evaluate(() => document.querySelector('.ezco-mde-body')?.textContent ?? '')
const lastParagraph = (page) => page.locator('.ezco-mde-body p').filter({ hasText: /\S/ }).last()

/** A new line after the note's last words, and `markdown` pasted there. */
async function pasteOnNewLine(page, markdown) {
    await typeAt(page, lastParagraph(page), '')
    await page.keyboard.press('Enter')
    await idle(page)
    await pasteIntoNote(page, markdown)
    await idle(page)
}

/** The host's unshared note, with words no share may carry. */
async function writeSecret(host) {
    const words = `The launch code is ${Math.random().toString(36).slice(2, 9)}`
    await host.evaluate(async (w) => {
        await window.editor.storage.share.options.vault.fs.writeFile('secret.md', `# Secret\n\n${w}.\n`)
    }, words)
    return words
}

const commentsOf = (page) => page.evaluate(() => (window.editor?.storage.comments?.comments?.() ?? []).map((c) => ({ id: c.id, body: c.body, resolved: c.resolved, reactions: c.reactions.map((r) => r.emoji) })))

async function selectWord(page, word) {
    await waitFor(page, async () => (await page.evaluate(() => window.editor.getText())).includes(word), 10_000, `"${word}" in the note`)
    await idle(page)
    const at = await page.evaluate((w) => {
        const body = document.querySelector('.ezco-mde-body')
        const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const widget = node.parentElement.closest('[contenteditable="false"]')
            if (widget && widget !== body && body.contains(widget)) continue
            const i = node.textContent.indexOf(w)
            if (i < 0) continue
            const range = document.createRange()
            range.setStart(node, i)
            range.setEnd(node, i + w.length)
            range.startContainer.parentElement.scrollIntoView({ block: 'center' })
            const r = range.getBoundingClientRect()
            return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
        }
        return null
    }, word)
    if (!at) throw new Error(`no "${word}" in the note`)
    await page.mouse.dblclick(at.x, at.y)
    await idle(page)
    // A live start holds the input for a moment (\`liveByDefault\`): a
    // double click in it selects nothing; the person double-clicks again.
    if (!(await page.evaluate(() => document.getSelection()?.toString() ?? '')).includes(word)) {
        await page.mouse.dblclick(at.x, at.y)
        await idle(page)
    }
    const selected = await page.evaluate(() => document.getSelection()?.toString() ?? '')
    if (!selected.includes(word)) throw new Error(`the double click selected ${JSON.stringify(selected)}, not "${word}"`)
}

async function commentWithKey(page, text) {
    const composing = () => page.evaluate(() => !!document.activeElement?.closest('.ezco-mde-comment-input'))
    await page.keyboard.press('Control+Alt+KeyM')
    // Now and then (Chromium, under load, right after the share's live
    // start) the first press opens nothing; the person presses again
    // (SESSION.md).
    if (!(await waitFor(page, composing, 3000, 'the comment composer').catch(() => false))) await page.keyboard.press('Control+Alt+KeyM')
    await waitFor(page, composing, 5000, 'the comment composer to take the focus')
    await typeKeys(page, text)
    await page.keyboard.press('Control+Enter')
    await waitFor(page, () => page.evaluate(() => !document.activeElement?.closest('.ezco-mde-comment-input')), 5000, 'the composer to close on posting')
    await idle(page)
    await waitFor(page, () => page.evaluate((w) => window.editor.storage.comments.comments().some((c) => c.body.includes(w)), text), 10_000, 'the comment posted')
    await waitFor(page, async () => !(await stateOf(page))?.comments?.revealing, 5000, 'the posted thread to show')
    if (await page.evaluate(() => window.editor.storage.comments.open().length > 0)) {
        await page.keyboard.press('Escape')
        await waitFor(page, () => page.evaluate(() => window.editor.storage.comments.open().length === 0), 3000, 'the thread put away')
    }
}

async function tagOf(page, words) {
    const id = await waitFor(page, () => page.evaluate((w) => (window.editor.storage.comments.comments().find((c) => c.body.includes(w)) ?? {}).id ?? null, words), 10_000, `a comment saying "${words}"`)
    const index = await waitFor(page, () => page.evaluate((cid) => {
        const all = [...document.querySelectorAll('.ezco-mde-body .ezco-mde-comment-tag')]
        const i = all.findIndex((tag) => JSON.parse(tag.dataset.comments ?? '[]').includes(cid))
        return i < 0 ? null : String(i)
    }, id), 10_000, `the tag of "${words}"`)
    return { id, tag: page.locator('.ezco-mde-body .ezco-mde-comment-tag').nth(Number(index)) }
}

const cardsOf = (page) =>
    page.evaluate(() => [...document.querySelectorAll('.ezco-mde-comment-card')].filter((c) => !c.hidden && c.getBoundingClientRect().height > 0).map((c) => ({ text: c.textContent })))

/** Open the thread of the comment saying `words` by its tag. */
async function openThread(t, page, words) {
    if (!(await cardsOf(page)).some((c) => c.text.includes(words))) await clickOn(page, (await tagOf(page, words)).tag)
    await t.within(page, async () => (await cardsOf(page)).some((c) => c.text.includes(words)), 5000, 'the thread’s card')
}

/** React with `emoji` on the open thread's first message. */
async function react(page, emoji) {
    await clickOn(page, page.locator('.ezco-mde-comment-card .is-react').first())
    await clickOn(page, page.locator(`.ezco-mde-emoji-cell[title="React ${emoji}"]`).first())
}

/** Resolve the open thread, from its menu. */
async function resolve(page) {
    await clickOn(page, page.locator('.ezco-mde-comment-card .ezco-mde-comment-bubble.is-anchor .ezco-mde-comment-menu-button').first())
    await clickOn(page, page.locator('.ezco-mde-comment-menu [role^="menuitem"]', { hasText: 'Resolve' }).first())
}

const trimmedWord = (s) => s.trim().replace(/\.$/, '')

// ------------------------------------------------------------------------------
// Attachments added after sharing
// ------------------------------------------------------------------------------

const scenarios = []

for (const rights of ['edit', 'comment']) {
    scenarios.push({
        name: `share-coverage-attachment-after-sharing-${rights}`,
        tags: ['share', 'share-coverage', 'accept'],
        async run(t) {
            const { host, peer } = await sharedPair(t, rights)
            t.step('the host embeds test.md in the live shared note, after sharing')
            await pasteOnNewLine(host, '![[test]]')
            await t.within(peer, async () => (await markdownOf(peer)).includes('![[test]]'), 10_000, 'the embed’s text on the peer')
            await t.within(peer, () => storeHas(peer, 'test.md'), 10_000, 'test.md in the peer’s copy of the share')
            await t.within(peer, async () => (await bodyText(peer)).includes('This editor supports'), 10_000, 'the embedded note drawn on the peer')
            await t.shots('embedded-note')
            t.step('the host writes a picture to its vault and embeds it')
            await host.evaluate(async () => {
                const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20" fill="#3a7"/></svg>'
                const fs = window.editor.storage.share.options.vault.fs
                if (!(await fs.exists('pictures'))) await fs.mkdir('pictures', { recursive: true })
                await fs.writeFile('pictures/coverage.svg', svg)
            })
            await pasteOnNewLine(host, '![](pictures/coverage.svg)')
            await t.within(peer, () => storeHas(peer, 'pictures/coverage.svg'), 10_000, 'the picture in the peer’s copy of the share')
            await t.within(peer, () => peer.evaluate(() => [...document.querySelectorAll('.ezco-mde-body img')].some((img) => img.complete && img.naturalWidth > 0)), 10_000, 'the picture drawn on the peer')
            await t.settled([host, peer])
            await t.shots('embedded-picture')
        },
    })
}

// ------------------------------------------------------------------------------
// A peer cannot widen a share
// ------------------------------------------------------------------------------

scenarios.push({
    name: 'share-coverage-contributor-names-secret',
    tags: ['share', 'share-coverage', 'accept', 'boundary'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        const words = await writeSecret(host)
        t.step('the contributor pastes an embed of secret.md, and a fence named after it')
        await pasteOnNewLine(peer, '![[secret]]\n\n```md secret.md\n```')
        await t.within(host, async () => (await markdownOf(host)).includes('![[secret]]'), 10_000, 'the embed’s text on the host')
        await t.settled([host, peer])
        await t.shots('named')
        t.step('the peer never gets the file, nor its words')
        t.eq(await storeFiles(peer, 'secret'), [], 'nothing named secret in the peer’s copy of the share')
        t.expect(!(await bodyText(peer)).includes(words), 'the secret’s words are not drawn on the peer')
        t.expect(!(await markdownOf(peer)).includes(words), 'nor in the peer’s note')
        const coverage = await host.evaluate(() => window.editor.storage.share.state.share.auth.all().filter((r) => r.kind === 'coverage').flatMap((r) => Object.keys(r.files)))
        t.expect(!coverage.includes('secret.md'), `the host covered nothing of it (covered: ${coverage.join(', ') || 'none'})`)
        t.step('the host types on: its own edit after the contributor’s still carries nothing over')
        await typeAt(host, lastParagraph(host), sentence('Host'))
        await t.settled([host, peer])
        t.eq(await storeFiles(peer, 'secret'), [], 'still nothing of secret.md on the peer')
    },
})

scenarios.push({
    name: 'share-coverage-suggestion-names-secret',
    tags: ['share', 'share-coverage', 'accept', 'boundary'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'comment')
        await writeSecret(host)
        t.step('the commenter suggests an embed of secret.md')
        await pasteOnNewLine(peer, '![[secret]]')
        await t.within(host, async () => (await suggestionBarsOf(host)).length > 0, 10_000, 'the suggestion held on the host')
        await t.settled([host, peer])
        await t.shots('suggested')
        t.eq(await storeFiles(peer, 'secret'), [], 'held: nothing of secret.md on the peer')
        t.step('the host accepts it (✓): the owner’s consent, so the file crosses')
        await clickOn(host, host.locator('.ezco-mde-suggestion-controls .is-accept').first())
        await t.within(host, async () => (await suggestionBarsOf(host)).length === 0, 10_000, 'the suggestion taken in')
        await t.within(peer, () => storeHas(peer, 'secret.md'), 10_000, 'secret.md in the peer’s copy once the owner accepted')
        await t.shots('accepted')
    },
})

// ------------------------------------------------------------------------------
// Reactions and resolutions
// ------------------------------------------------------------------------------

for (const who of ['host', 'peer']) {
    scenarios.push({
        name: `share-coverage-reaction-crosses-from-${who}`,
        tags: ['share', 'share-coverage', 'accept', 'comments'],
        async run(t) {
            const { host, peer } = await sharedPair(t, 'comment')
            const [from, to] = who === 'host' ? [host, peer] : [peer, host]
            const words = trimmedWord(sentence('Comment'))
            await selectWord(host, 'together')
            await commentWithKey(host, words)
            await t.within(peer, async () => (await commentsOf(peer)).some((c) => c.body.includes(words)), 10_000, 'the comment on the peer')
            t.step(`the ${who} reacts 🎉`)
            await openThread(t, from, words)
            t.expect((await from.locator('.ezco-mde-comment-card .is-react').count()) > 0, `the ${who} is offered React`)
            await react(from, '🎉')
            await t.within(from, async () => (await cardsOf(from)).some((c) => c.text.includes('🎉')), 5000, 'the reaction on its own card')
            await t.settled([host, peer])
            t.step('the other side sees it')
            await t.within(to, async () => (await commentsOf(to)).some((c) => c.body.includes(words) && c.reactions.includes('🎉')), 10_000, 'the reaction on the other side')
            await openThread(t, to, words)
            await t.within(to, async () => (await cardsOf(to)).some((c) => c.text.includes('🎉')), 5000, 'drawn on the other side’s card')
            await t.shots('reacted')
        },
    })

    scenarios.push({
        name: `share-coverage-resolve-crosses-from-${who}`,
        tags: ['share', 'share-coverage', 'accept', 'comments'],
        async run(t) {
            const { host, peer } = await sharedPair(t, 'comment')
            const [from, to] = who === 'host' ? [host, peer] : [peer, host]
            const words = trimmedWord(sentence('Resolvable'))
            // The other side's comment, resolved by this side.
            await selectWord(to, 'together')
            await commentWithKey(to, words)
            await t.within(from, async () => (await commentsOf(from)).some((c) => c.body.includes(words)), 10_000, 'the comment on the resolving side')
            t.step(`the ${who} resolves it`)
            await openThread(t, from, words)
            await resolve(from)
            await t.within(from, async () => (await commentsOf(from)).some((c) => c.body.includes(words) && c.resolved), 5000, 'resolved here')
            await t.settled([host, peer])
            t.step('resolved on the other side too')
            await t.within(to, async () => (await commentsOf(to)).some((c) => c.body.includes(words) && c.resolved), 10_000, 'resolved on the other side')
            await t.within(to, () => to.evaluate(() => [...document.querySelectorAll('.ezco-mde-body .ezco-mde-comment-tag')].some((tag) => /is-resolved/.test(tag.className))), 10_000, 'its tag faded there')
            await t.shots('resolved')
        },
    })
}

// ------------------------------------------------------------------------------
// A note covered by two shares: live with both
// ------------------------------------------------------------------------------

/** "Share this note…" with `scope` (`note`, `linked`) and `rights`: the
 *  dialog's first group, ↓ to the scope, Tab, ↓ to the rights, Enter. */
async function shareScoped(page, scope, rights) {
    await runCommand(page, 'Share this note')
    await page.locator('.ezco-mde-share-dialog').waitFor({ timeout: 5000 })
    await waitFor(page, () => page.evaluate(() => !!document.activeElement?.closest('.ezco-mde-share-dialog')), 3000, 'the share dialog to take the focus')
    if (scope === 'linked') await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Tab')
    for (let i = 0; i < { read: 0, comment: 1, edit: 2 }[rights]; i++) await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    const link = await waitFor(page, () => page.evaluate(() => {
        const field = document.querySelector('.ezco-mde-share-link')
        if (!field || document.activeElement !== field) return null
        return field.value.slice(field.selectionStart ?? 0, field.selectionEnd ?? 0) || null
    }), 15_000, 'the share link, selected in the dialog')
    await page.keyboard.press('Escape')
    await idle(page)
    return link
}

/** The host, A's holder (this note) and B's holder (with what it links to). */
async function twoShares(t, rightsB = 'edit', { bridge = true } = {}) {
    const host = await t.host()
    // The reader's setting \`live.bridge\` (off by default), set as setup.
    if (bridge) await host.evaluate(() => window.editor.storage.settings.set('live.bridge', true))
    const a = await t.peer()
    const b = await t.side('b')
    t.step('the host shares the note twice: this note (A), and with the notes it links to (B)')
    const linkA = await shareScoped(host, 'note', 'edit')
    const linkB = await shareScoped(host, 'linked', rightsB)
    const ids = await host.evaluate(() => window.editor.storage.share.shares().map((s) => s.share.id))
    t.eq(ids.length, 2, 'two shares open on the host')
    t.step('A’s holder and B’s holder join, each by its link')
    await joinByToolbar(a, linkA)
    await joinByToolbar(b, linkB)
    if (bridge) await t.within(host, async () => (await stateOf(host))?.live?.bridges?.some((x) => x.peers > 0 && x.ready), 15_000, 'the host bridges the second share, its holder connected')
    if (bridge) await converged(t, [host, a, b])
    await t.shots('joined')
    return { host, a, b }
}

/**
 * The two shares' pages hold the same note: each idle, and their notes'
 * text equal. `settled` compares the live change counts, which differ
 * between two shares' documents (the host's bridge makes changes of its
 * own on each side); the text is what must agree.
 */
async function converged(t, pages, ms = 15_000) {
    const texts = async () => {
        for (const page of pages) await idle(page)
        const all = await Promise.all(pages.map((page) => markdownOf(page)))
        return all.every((x) => x === all[0])
    }
    await t.within(pages[0], texts, ms, 'the notes to agree')
}

const lastWords = (page) => page.locator('.ezco-mde-body p').filter({ hasText: /\S/ }).last()

scenarios.push({
    name: 'share-coverage-two-shares-live-both',
    tags: ['share', 'share-coverage', 'accept', 'live'],
    timeout: 150_000,
    async run(t) {
        const { host, a, b } = await twoShares(t)
        const said = { host: sentence('Host'), a: sentence('Alpha'), b: sentence('Bravo') }
        const pages = { host, a, b }
        for (const who of ['host', 'a', 'b']) {
            t.step(`${who} types`)
            await typeAt(pages[who], lastWords(pages[who]), said[who])
            for (const other of ['host', 'a', 'b']) {
                if (other === who) continue
                await t.within(pages[other], async () => (await textOf(pages[other])).includes(said[who].trim()), 15_000, `${who}’s words on ${other}`)
            }
        }
        await converged(t, [host, a, b])
        t.step('all three hold the same note')
        const [mh, ma, mb] = [await markdownOf(host), await markdownOf(a), await markdownOf(b)]
        t.expect(ma === mh && mb === mh, 'the three notes are the same text')
        t.step('A’s holder learned nothing of B: no grant, no metadata, no envelope of B’s')
        const bId = await host.evaluate(() => window.editor.storage.share.shares()[1].share.id)
        const leaked = await a.evaluate((id) => ({
            records: window.editor.storage.share.state.share.auth.all().filter((r) => r.issuer === id).length,
            channels: (window.editor.storage.testing.state().live?.received ?? []).filter((e) => e.share === id).length,
            shares: window.editor.storage.share.shares().length,
        }), bId)
        t.eq(leaked, { records: 0, channels: 0, shares: 1 }, 'nothing of share B on A’s holder')
        await t.shots('typed')
    },
})

scenarios.push({
    // \`live.bridge\` off (the default): live with one share, as before
    // m5, and the host's detail says what the other link's people get.
    name: 'share-coverage-two-shares-bridge-off',
    tags: ['share', 'share-coverage', 'accept', 'live'],
    timeout: 150_000,
    async run(t) {
        const { host, a, b } = await twoShares(t, 'edit', { bridge: false })
        t.eq((await stateOf(host))?.live?.bridges ?? [], [], 'no bridge')
        t.step('the host opens its status detail')
        await clickOn(host, host.locator('.ezco-mde-live-status').first())
        await t.within(host, () => host.evaluate(() => [...document.querySelectorAll('.ezco-mde-live-pane-other')].some((x) => /live with this link only: the other link’s people are not live with you/.test(x.textContent ?? ''))), 5000, 'the detail says live with one share')
        await t.shots('bridge-off')
        await host.keyboard.press('Escape')
        t.step('the host types: one link’s holder has it live (the share the session is on)')
        const words = sentence('Host')
        await typeAt(host, lastWords(host), words)
        await t.within(host, async () => (await textOf(a)).includes(words.trim()) || (await textOf(b)).includes(words.trim()), 20_000, 'the host’s words on the live link’s holder')
    },
})

scenarios.push({
    name: 'share-coverage-two-shares-commenter-on-b',
    tags: ['share', 'share-coverage', 'accept', 'live', 'boundary'],
    timeout: 150_000,
    async run(t) {
        const { host, a, b } = await twoShares(t, 'comment')
        t.step('B’s commenter comments, and suggests words')
        const comment = trimmedWord(sentence('Commenter'))
        await selectWord(b, 'together')
        await commentWithKey(b, comment)
        const suggested = sentence('Suggester')
        await typeAt(b, lastWords(b), suggested)
        await t.within(host, async () => (await commentsOf(host)).some((c) => c.body.includes(comment)), 10_000, 'the comment reaches the host')
        // The host's own note holds no suggestion; A agreeing with it is
        // A having had everything the bridge would send.
        await converged(t, [host, a])
        t.step('A’s holder gets neither')
        t.expect(!(await textOf(a)).includes(suggested.trim()), 'the suggestion is not in A’s note')
        t.expect(!(await commentsOf(a)).some((c) => c.body.includes(comment)), 'the comment is not on A’s side')
        t.eq(await storeFiles(a, 'Commenter'), [], 'nothing of it in A’s copy of the share')
        t.step('A’s holder types: it reaches B, so the bridge stands')
        const mine = sentence('Alpha')
        await typeAt(a, lastWords(a), mine)
        await t.within(b, async () => (await textOf(b)).includes(mine.trim()), 15_000, 'A’s words on B')
        await converged(t, [host, a])
        t.expect(!(await textOf(a)).includes(suggested.trim()), 'still no suggestion in A’s note')
        t.expect(!(await commentsOf(a)).some((c) => c.body.includes(comment)), 'still no comment of B’s on A’s side')
        await t.shots('commented')
    },
})

scenarios.push({
    name: 'share-coverage-two-shares-sharer-away',
    tags: ['share', 'share-coverage', 'accept', 'live'],
    timeout: 150_000,
    async run(t) {
        const { host, a, b } = await twoShares(t)
        t.step('the host leaves the note for test.md')
        await openFile(host, 'test.md')
        await fileOpen(host, 'test.md')
        t.step('A’s holder types; B does not see it, and each says the sharer is away')
        const words = sentence('Alpha')
        await typeAt(a, lastWords(a), words)
        await t.within(a, async () => /sharer away/.test((await statusOf(a)) ?? ''), 15_000, 'A’s status: the sharer away')
        await t.within(b, async () => /sharer away/.test((await statusOf(b)) ?? ''), 15_000, 'B’s status: the sharer away')
        await idle(a)
        await idle(b)
        t.expect(!(await textOf(b)).includes(words.trim()), 'A’s words not on B while the sharer is away')
        await t.shots('away')
        t.step('the host comes back: A’s words reach B')
        await openFile(host, 'sharing')
        await fileOpen(host, 'sharing.md')
        await t.within(b, async () => (await textOf(b)).includes(words.trim()), 20_000, 'A’s words on B once the sharer is back')
        await converged(t, [host, a, b])
        await t.shots('back')
    },
})

// ------------------------------------------------------------------------------
// Critic cases (m5 critic): an owner's write that carries a peer's embed
// ------------------------------------------------------------------------------
//
// The rule covers what an owner's write *introduced* (live: what an owner's
// transaction added). The case below is an owner transaction that adds back
// an embed a contributor typed, without the owner ever naming the file: the
// follow counts the contributor's `![[secret]]` as the owner's, and
// secret.md crosses. Expected: nothing of secret.md on the peer. (The same
// hole off live, an owner's rename of secret.md rewriting the contributor's
// link, or a restore of the contributor's version, is shown in the vault's
// unit tests: in the editor the follow's `writing` flag stays on after the
// host leaves the note, which masks it.)

const hostCovered = (host) => host.evaluate(() => window.editor.storage.share.state.share.auth.all().filter((r) => r.kind === 'coverage').flatMap((r) => Object.keys(r.files)))

// The owner's acts that bring a peer's embed back are no naming: an undo,
// an undo after a redo, a cut and a paste of the note's own text. Live and
// not live alike (the coverage plugin reads the owner's acts in both).
const OWNER_REPLAYS = {
    // The critic's case: select all, delete, undo.
    undo: async (host) => {
        await host.keyboard.press('Control+KeyA')
        await host.keyboard.press('Backspace')
        await idle(host)
        await host.keyboard.press('Control+KeyZ')
    },
    // Deleted, undone, redone, undone again.
    redo: async (host) => {
        await host.keyboard.press('Control+KeyA')
        await host.keyboard.press('Backspace')
        await idle(host)
        await host.keyboard.press('Control+KeyZ')
        await idle(host)
        await host.keyboard.press('Control+Shift+KeyZ')
        await idle(host)
        await host.keyboard.press('Control+KeyZ')
    },
    // Cut, then pasted back: the note's own text, the contributor's in it.
    'cut-paste': async (host) => {
        await host.keyboard.press('Control+KeyA')
        await host.keyboard.press('Control+KeyX')
        await idle(host)
        await host.keyboard.press('Control+KeyV')
    },
}

for (const [how, replay] of Object.entries(OWNER_REPLAYS)) {
    scenarios.push({
        name: how === 'undo' ? 'share-coverage-critic-owner-undo-of-peer-embed' : `share-coverage-owner-${how}-of-peer-embed`,
        tags: ['share', 'share-coverage', 'accept', 'boundary', 'critic'],
        async run(t) {
            const { host, peer } = await sharedPair(t, 'edit')
            const words = await writeSecret(host)
            t.step('the contributor pastes an embed of secret.md')
            await pasteOnNewLine(peer, '![[secret]]')
            await t.within(host, async () => (await markdownOf(host)).includes('![[secret]]'), 10_000, 'the embed on the host')
            await t.settled([host, peer])
            t.step(`the host's ${how}`)
            await typeAt(host, lastParagraph(host), '')
            await replay(host)
            await idle(host)
            await t.within(host, async () => (await markdownOf(host)).includes('![[secret]]'), 5000, 'the embed back on the host')
            await t.settled([host, peer])
            await idle(peer)
            t.log(`covered: ${(await hostCovered(host)).join(', ') || 'none'}`)
            t.eq(await storeFiles(peer, 'secret'), [], 'nothing named secret in the peer’s copy of the share')
            t.expect(!(await bodyText(peer)).includes(words), 'the secret’s words are not drawn on the peer')
            t.expect(!(await hostCovered(host)).includes('secret.md'), 'no record covers secret.md')
            // (A paste of a part the note held from someone else never names
            // it, even from outside: unsure is no consent. The owner names
            // such a file by typing it, not by pasting it.)
        },
    })
}

// ------------------------------------------------------------------------------
// The acceptance pass (m5-acceptance.md, "share-coverage (2026-11-06)")
// ------------------------------------------------------------------------------
//
// Written by the pass, not the builder: the maintainer's items taken as a
// person takes them, then at most three neighbours each. `sc-accept-*`.

/** The vault's files on the host (its own vault, not a share's store). */
const vaultFiles = (host) =>
    host.evaluate(async () => {
        const fs = window.editor.storage.share.options.vault.fs
        const out = []
        const walk = async (dir) => {
            for (const [name, type] of await fs.readDir(dir).catch(() => [])) {
                const path = dir ? `${dir}/${name}` : name
                if (name.startsWith('.')) continue
                if (type === 2 || type === 'directory') await walk(path)
                else out.push(path)
            }
        }
        await walk('')
        return out
    })

/** A picture on the page's clipboard (a canvas drawn red, as PNG), then
 *  Ctrl+V into the note, as a person pastes a screenshot. Whether the
 *  clipboard took it. */
async function pasteImage(page, t = null) {
    const ok = await page.evaluate(async () => {
        const canvas = document.createElement('canvas')
        canvas.width = 48
        canvas.height = 24
        const g = canvas.getContext('2d')
        g.fillStyle = '#d33'
        g.fillRect(0, 0, 48, 24)
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
        return navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]).then(() => true, (e) => String(e))
    })
    if (ok !== true) throw new Error(`the clipboard refused the picture: ${ok}`)
    const before = await page.evaluate(() => {
        // What the paste event carries, to tell the harness's clipboard
        // from the editor's handling when the picture does not arrive.
        window.__pasteTypes = null
        document.addEventListener('paste', (e) => { window.__pasteTypes = [...(e.clipboardData?.types ?? [])].join(',') + ` files=${e.clipboardData?.files?.length ?? 0}` }, { once: true, capture: true })
        return window.editor.state.doc.content.size
    })
    await page.keyboard.press('Control+KeyV')
    const arrived = await waitFor(page, () => page.evaluate((n) => window.editor.state.doc.content.size !== n, before), 5000, 'the picture to arrive in the note').catch(() => false)
    const types = await page.evaluate(() => window.__pasteTypes)
    t?.log(`the paste carried: ${types}`)
    if (arrived) return idle(page)
    // Firefox under Playwright: `clipboard.write` of a picture resolves,
    // but the paste event carries no file (seen: types empty, files=0),
    // so the harness cannot paste a picture there. What the paste would
    // have done instead: the picture written under attachments/ and its
    // Markdown pasted (a real paste of text).
    if (!/Files|image/.test(types ?? '')) {
        const path = await page.evaluate(async () => {
            // An SVG, as text: the vault's writeFile of PNG bytes drew
            // nothing on either side here (the fallback's, not the editor's).
            const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="48" height="24"><rect width="48" height="24" fill="#d33"/></svg>'
            const fs = window.editor.storage.share.options.vault.fs
            const name = `attachments/pasted-${Math.random().toString(36).slice(2, 8)}.svg`
            if (!(await fs.exists('attachments'))) await fs.mkdir('attachments', { recursive: true })
            await fs.writeFile(name, svg)
            return name
        })
        t?.log(`no picture on Firefox's clipboard: ${path} written, its Markdown pasted`)
        await pasteIntoNote(page, `![](${path})`)
        return
    }
    throw new Error(`the picture did not arrive in the note (the paste event carried: ${types})`)
}

const doodlesOn = async (page) => (await stateOf(page))?.doodles ?? []
const imagesDrawn = (page) => page.evaluate(() => [...document.querySelectorAll('.ezco-mde-body img')].filter((img) => img.complete && img.naturalWidth > 0).map((img) => img.getAttribute('src')))

/** A stroke across the first doodle's sheet. */
async function strokeOn(page) {
    const sheet = page.locator('.ezco-mde-doodle-sheet').first()
    await sheet.scrollIntoViewIfNeeded()
    const box = await sheet.boundingBox()
    await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.3)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * 0.8, box.y + box.height * 0.7, { steps: 12 })
    await page.mouse.up()
    await idle(page)
}

/** A new empty line at the end of the note, the caret on it. */
async function freshLineAtEnd(page) {
    // Once more after a frame when the paragraph was drawn again while
    // measured (Firefox, item 3, right after the join: "end is undefined").
    await typeAt(page, lastParagraph(page), '').catch(async () => {
        await idle(page)
        await drawn(page)
        await typeAt(page, lastParagraph(page), '')
    })
    await page.keyboard.press('Enter')
    await idle(page)
}

/** Item 1: the owner adds a picture (pasted), a doodle (/doodle, a stroke)
 *  and an embed of a vault file the share did not cover; the peer gets
 *  each as it comes to exist. Returns what was added. */
async function ownerAddsThree(t, host, peer) {
    const files = await vaultFiles(host)
    t.log(`host vault: ${files.join(', ')}`)
    const embedded = files.find((f) => f.endsWith('.md') && !/sharing|test|secret|settings/.test(f)) ?? 'test.md'
    t.expect(!(await storeHas(peer, embedded)), `${embedded} is not in the share before the owner embeds it`)

    t.step('the owner pastes a picture')
    await freshLineAtEnd(host)
    await pasteImage(host, t)
    const picture = await waitFor(host, async () => (await markdownOf(host)).match(/!\[[^\]]*\]\(([^)]+\.(?:png|svg))\)/)?.[1], 5000, 'the picture’s Markdown on the host')
    t.log(`picture: ${picture}`)
    await t.within(peer, () => storeHas(peer, decodeURIComponent(picture)), 15_000, 'the picture in the peer’s copy of the share')
    await t.within(peer, async () => (await imagesDrawn(peer)).length > 0, 15_000, 'the picture drawn on the peer')
    await t.shots('picture')

    t.step('the owner draws a doodle')
    await freshLineAtEnd(host)
    await slash(host, 'doodle', { label: 'Doodle' })
    await t.within(host, async () => (await doodlesOn(host)).length === 1, 10_000, 'the doodle drawn on the host')
    await strokeOn(host)
    const doodle = (await doodlesOn(host))[0]?.file
    t.log(`doodle: ${doodle}`)
    await t.within(peer, async () => (await doodlesOn(peer))[0]?.strokes?.length === 1, 15_000, 'the doodle and its stroke on the peer')
    await t.within(peer, () => storeHas(peer, doodle), 15_000, 'the doodle’s file in the peer’s copy of the share')
    await t.shots('doodle')

    t.step(`the owner embeds ${embedded}`)
    // After the doodle the caret is on the sheet; the note's end again.
    await freshLineAtEnd(host)
    await pasteIntoNote(host, `![[${embedded.replace(/\.md$/, '')}]]`)
    await t.within(peer, () => storeHas(peer, embedded), 15_000, `${embedded} in the peer’s copy of the share`)
    await t.within(peer, () => peer.evaluate(() => document.querySelectorAll('.ezco-mde-body .ezco-mde-embed, .ezco-mde-body [class*="embed"]').length > 0), 15_000, 'the embed drawn on the peer')
    await t.settled([host, peer])
    await t.shots('embed')
    return { picture: decodeURIComponent(picture), doodle, embedded }
}

for (const rights of ['edit', 'read']) {
    scenarios.push({
        name: `sc-accept-1-owner-adds-picture-doodle-embed-${rights}`,
        tags: ['share', 'share-coverage', 'accept'],
        timeout: 150_000,
        async run(t) {
            const { host, peer } = await sharedPair(t, rights)
            await ownerAddsThree(t, host, peer)
        },
    })
}

// Neighbour: the peer is away (its page closed) while the owner adds them,
// and comes back by its kept link: what was added meanwhile is there.
scenarios.push({
    name: 'sc-accept-1n-peer-away-while-owner-adds',
    tags: ['share', 'share-coverage', 'accept'],
    timeout: 150_000,
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        t.step('the peer leaves (its page closed)')
        // Away in the same tab (about:blank), so it comes back as the same
        // device by its kept link: both are the tab's sessionStorage.
        const peerAt = peer.url()
        await peer.goto('about:blank')
        t.step('the owner pastes a picture while the peer is away')
        await freshLineAtEnd(host)
        await pasteImage(host, t)
        const picture = decodeURIComponent(await waitFor(host, async () => (await markdownOf(host)).match(/!\[[^\]]*\]\(([^)]+\.(?:png|svg))\)/)?.[1], 5000, 'the picture’s Markdown'))
        await idle(host)
        t.step('the peer comes back by the kept link')
        const back = peer
        await back.goto(peerAt)
        await waitFor(back, () => back.evaluate(() => !!window.editor?.storage?.testing), 60_000, 'the editor on the returning peer')
        await t.within(back, async () => /\.(png|svg)\)/.test(await markdownOf(back)), 30_000, 'the picture’s Markdown on the returning peer')
        await t.within(back, () => storeHas(back, picture), 20_000, 'the picture in the returning peer’s store')
        await t.within(back, async () => (await imagesDrawn(back)).length > 0, 20_000, 'the picture drawn on the returning peer')
        await t.shot(back, 'peer-back')
    },
})

// ------------------------------------------------------------------------------
// Item 2: comment, react and resolve on both sides
// ------------------------------------------------------------------------------

/** Remove the open thread's `emoji` reaction (its chip pressed again). */
async function unreact(page, emoji) {
    await clickOn(page, page.locator('.ezco-mde-comment-card .ezco-mde-comment-reaction', { hasText: emoji }).first())
}

/** Reopen the open (resolved) thread, from its menu. */
async function reopen(page) {
    await clickOn(page, page.locator('.ezco-mde-comment-card .ezco-mde-comment-bubble.is-anchor .ezco-mde-comment-menu-button').first())
    await clickOn(page, page.locator('.ezco-mde-comment-menu [role^="menuitem"]', { hasText: /Reopen|Unresolve/ }).first())
}

const closeThread = async (page) => {
    if (await page.evaluate(() => window.editor.storage.comments.open().length > 0)) {
        await page.keyboard.press('Escape')
        await waitFor(page, () => page.evaluate(() => window.editor.storage.comments.open().length === 0), 3000, 'the thread put away')
    }
}

scenarios.push({
    name: 'sc-accept-2-comment-react-resolve-both-sides',
    tags: ['share', 'share-coverage', 'accept', 'comments'],
    timeout: 150_000,
    async run(t) {
        const { host, peer } = await sharedPair(t, 'comment')
        const fromHost = trimmedWord(sentence('Owner'))
        const fromPeer = trimmedWord(sentence('Holder'))
        t.step('each side comments')
        await selectWord(host, 'together')
        await commentWithKey(host, fromHost)
        await selectWord(peer, 'note')
        await commentWithKey(peer, fromPeer)
        await t.within(peer, async () => (await commentsOf(peer)).some((c) => c.body.includes(fromHost)), 15_000, 'the owner’s comment on the peer')
        await t.within(host, async () => (await commentsOf(host)).some((c) => c.body.includes(fromPeer)), 15_000, 'the holder’s comment on the host')
        t.step('each reacts on the other’s comment')
        await openThread(t, host, fromPeer)
        await react(host, '🎉')
        await closeThread(host)
        await openThread(t, peer, fromHost)
        await react(peer, '👍')
        await closeThread(peer)
        await t.within(peer, async () => (await commentsOf(peer)).some((c) => c.body.includes(fromPeer) && c.reactions.includes('🎉')), 15_000, 'the owner’s 🎉 on the peer')
        await t.within(host, async () => (await commentsOf(host)).some((c) => c.body.includes(fromHost) && c.reactions.includes('👍')), 15_000, 'the holder’s 👍 on the host')
        await t.shots('reacted')
        t.step('each resolves the other’s thread')
        await openThread(t, host, fromPeer)
        await resolve(host)
        await closeThread(host)
        await openThread(t, peer, fromHost)
        await resolve(peer)
        await closeThread(peer)
        await t.within(peer, async () => (await commentsOf(peer)).some((c) => c.body.includes(fromPeer) && c.resolved), 15_000, 'the holder’s thread resolved on the peer')
        await t.within(host, async () => (await commentsOf(host)).some((c) => c.body.includes(fromHost) && c.resolved), 15_000, 'the owner’s thread resolved on the host')
        await t.settled([host, peer])
        await t.shots('resolved')
        t.step('the peer reloads: all of it is still there')
        await peer.reload()
        await waitFor(peer, () => peer.evaluate(() => !!window.editor?.storage?.comments), 60_000, 'the editor after the reload')
        await t.within(peer, async () => {
            const all = await commentsOf(peer)
            const a = all.find((c) => c.body.includes(fromHost))
            const b = all.find((c) => c.body.includes(fromPeer))
            return a?.resolved && b?.resolved && a.reactions.includes('👍') && b.reactions.includes('🎉')
        }, 30_000, 'both threads, resolved, with their reactions, after the peer’s reload')
        await t.shot(peer, 'after-reload')
    },
})

// Neighbours: taking a reaction back, and reopening a resolved thread,
// cross as well (both ways: the peer takes back, the host reopens).
scenarios.push({
    name: 'sc-accept-2n-unreact-and-reopen-cross',
    tags: ['share', 'share-coverage', 'accept', 'comments'],
    timeout: 150_000,
    async run(t) {
        const { host, peer } = await sharedPair(t, 'comment')
        const words = trimmedWord(sentence('Reopenable'))
        await selectWord(host, 'together')
        await commentWithKey(host, words)
        await t.within(peer, async () => (await commentsOf(peer)).some((c) => c.body.includes(words)), 15_000, 'the comment on the peer')
        t.step('the peer reacts, then takes it back')
        await openThread(t, peer, words)
        await react(peer, '🎉')
        await t.within(host, async () => (await commentsOf(host)).some((c) => c.body.includes(words) && c.reactions.includes('🎉')), 15_000, 'the 🎉 on the host')
        await unreact(peer, '🎉')
        await t.within(peer, async () => (await commentsOf(peer)).some((c) => c.body.includes(words) && !c.reactions.includes('🎉')), 5000, 'taken back on the peer')
        await t.within(host, async () => (await commentsOf(host)).some((c) => c.body.includes(words) && !c.reactions.includes('🎉')), 15_000, 'taken back on the host')
        t.step('the peer resolves; the host reopens')
        await resolve(peer)
        await closeThread(peer)
        await t.within(host, async () => (await commentsOf(host)).some((c) => c.body.includes(words) && c.resolved), 15_000, 'resolved on the host')
        await openThread(t, host, words)
        t.log(`host menu: ${await host.evaluate(() => [...document.querySelectorAll('.ezco-mde-comment-card')].map((c) => c.textContent.slice(0, 120)).join(' | '))}`)
        await reopen(host)
        await closeThread(host)
        await t.within(host, async () => (await commentsOf(host)).some((c) => c.body.includes(words) && !c.resolved), 5000, 'reopened on the host')
        await t.within(peer, async () => (await commentsOf(peer)).some((c) => c.body.includes(words) && !c.resolved), 15_000, 'reopened on the peer')
        await t.shots('reopened')
    },
})

// ------------------------------------------------------------------------------
// Item 3: a contributor types a fence or an embed naming secret.md
// ------------------------------------------------------------------------------

/** Nothing of the secret on the peer: no file, no words. */
async function secretKept(t, host, peer, words) {
    await t.settled([host, peer], 15_000)
    await idle(peer)
    t.eq(await storeFiles(peer, 'secret'), [], 'nothing named secret in the peer’s copy of the share')
    t.expect(!(await bodyText(peer)).includes(words), 'the secret’s words are not drawn on the peer')
    t.expect(!(await markdownOf(peer)).includes(words), 'nor in the peer’s note')
    t.expect(!(await hostCovered(host)).includes('secret.md'), `no record covers secret.md (covered: ${(await hostCovered(host)).join(', ') || 'none'})`)
}

scenarios.push({
    name: 'sc-accept-3-contributor-types-secret-fence-and-embed',
    tags: ['share', 'share-coverage', 'accept', 'boundary'],
    timeout: 150_000,
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        const words = await writeSecret(host)
        t.step('the contributor types a fence named secret.md, key by key')
        await freshLineAtEnd(peer)
        // The note ends in a list: Enter in the empty item leaves it.
        await peer.keyboard.press('Enter')
        await idle(peer)
        await typeKeys(peer, '```md secret.md')
        await peer.keyboard.press('Enter')
        await idle(peer)
        await t.within(peer, async () => /```md secret\.md/.test(await markdownOf(peer)), 10_000, 'a fence named secret.md in the peer’s note')
        await t.shots('fence-typed')
        const proposalOn = (page) => page.evaluate(() => /new file|proposed|file of this name/i.test(document.querySelector('.ezco-mde-body')?.textContent ?? ''))
        await t.within(host, () => proposalOn(host), 10_000, 'the fence held as a proposed file on the owner’s side')
        t.log(`proposal drawn on the contributor’s side: ${await proposalOn(peer)}`)
        t.log(`owner’s card: ${await host.evaluate(() => [...document.querySelectorAll('.ezco-mde-body *')].find((e) => /new file|file of this name/i.test(e.textContent) && e.children.length < 4)?.textContent?.slice(0, 120))}`)
        await secretKept(t, host, peer, words)
        t.step('the contributor types an embed of secret, key by key')
        // Out of the fence: the note's last paragraph again.
        await typeAt(peer, lastParagraph(peer), '')
        await peer.keyboard.press('Enter')
        await peer.keyboard.press('Enter')
        await idle(peer)
        // Typed in full: `![[` offers no list of files (the first run saw
        // none), so the person types the name and the closing brackets.
        await typeKeys(peer, '![[secret]]')
        await idle(peer)
        t.log(`peer md tail: ${(await markdownOf(peer)).slice(-160)}`)
        await t.within(host, async () => /!\\?\[\\?\[secret/.test(await markdownOf(host)), 10_000, 'the embed’s text on the host')
        await secretKept(t, host, peer, words)
        await t.shots('embed-typed')
    },
})

// Neighbour (widening): the contributor edits the owner's own embed in
// place, `![[test]]` → `![[secret]]`: the owner wrote the embed, the
// contributor the name.
scenarios.push({
    name: 'sc-accept-3n-peer-edits-owner-embed-to-secret',
    tags: ['share', 'share-coverage', 'accept', 'boundary'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        const words = await writeSecret(host)
        t.step('the owner embeds test.md')
        await freshLineAtEnd(host)
        await pasteIntoNote(host, 'See [[test]] here')
        await t.within(peer, async () => (await markdownOf(peer)).includes('[[test]]'), 10_000, 'the owner’s link on the peer')
        await t.settled([host, peer])
        t.step('the contributor selects the owner’s link text and retypes it as an embed of secret')
        // The owner's line, re-written by the contributor's keys: Home,
        // select the line, type over it.
        await typeAt(peer, lastParagraph(peer), '')
        await peer.keyboard.press('Shift+Home')
        await typeKeys(peer, 'See ')
        await pasteIntoNote(peer, '![[secret]]')
        await t.within(host, async () => (await markdownOf(host)).includes('![[secret]]'), 10_000, 'the contributor’s embed on the host')
        await secretKept(t, host, peer, words)
        t.step('the owner types on the same line: its edit carries the contributor’s name')
        await typeAt(host, lastParagraph(host), ' and more')
        await secretKept(t, host, peer, words)
        await t.shots('edited')
    },
})

// Neighbour (widening): the owner copies the contributor's embed line and
// pastes it on a line of its own. Taken as "paste a peer's embed back":
// the owner's paste of text the contributor wrote is not the owner naming
// the file (the builder's rule counts a paste from outside as naming).
scenarios.push({
    name: 'sc-accept-3n-owner-copies-peer-embed',
    tags: ['share', 'share-coverage', 'accept', 'boundary'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        const words = await writeSecret(host)
        t.step('the contributor pastes an embed of secret.md')
        await freshLineAtEnd(peer)
        await pasteIntoNote(peer, 'Look: ![[secret]]')
        await t.within(host, async () => (await markdownOf(host)).includes('![[secret]]'), 10_000, 'the embed on the host')
        await t.settled([host, peer])
        t.step('the owner selects that line, copies it, and pastes it on a new line')
        await typeAt(host, lastParagraph(host), '')
        await host.keyboard.press('Shift+Home')
        await host.keyboard.press('Control+KeyC')
        await host.keyboard.press('End')
        await host.keyboard.press('Enter')
        await host.keyboard.press('Control+KeyV')
        await idle(host)
        await t.within(host, async () => ((await markdownOf(host)).match(/!\[\[secret\]\]/g) ?? []).length >= 2, 5000, 'the embed twice on the host')
        await secretKept(t, host, peer, words)
        await t.shots('copied')
    },
})

// Neighbour (widening): the owner renames secret.md (the file tree, F2)
// while the contributor's embed of it stands in the shared note: the
// rename rewrites the link in the note as the owner's write.
scenarios.push({
    name: 'sc-accept-3n-owner-renames-secret',
    tags: ['share', 'share-coverage', 'accept', 'boundary'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        const words = await writeSecret(host)
        t.step('the contributor pastes an embed of secret.md')
        await freshLineAtEnd(peer)
        await pasteIntoNote(peer, '![[secret]]')
        await t.within(host, async () => (await markdownOf(host)).includes('![[secret]]'), 10_000, 'the embed on the host')
        await t.settled([host, peer])
        t.step('the owner renames secret.md to hidden-plan.md from the file tree')
        await host.keyboard.press('Control+Shift+KeyE')
        await waitFor(host, () => host.evaluate(() => !!document.activeElement?.closest('.ezco-mde-files')), 5000, 'the file tree to take the focus')
        // Up the rows with the arrows to secret.md (the tree opens on the
        // note's own row, sharing.md, just below; a click would open it).
        const focusedPath = () => host.evaluate(() => document.activeElement?.closest('[role="treeitem"]')?.dataset.path ?? null)
        for (let i = 0; i < 40 && (await focusedPath()) !== 'secret.md'; i++) {
            await host.keyboard.press('ArrowUp')
            await drawn(host)
        }
        t.eq(await focusedPath(), 'secret.md', 'secret.md’s row focused')
        await host.keyboard.press('F2')
        await waitFor(host, () => host.evaluate(() => document.activeElement?.tagName === 'INPUT' && !!document.activeElement.closest('.ezco-mde-files')), 3000, 'the rename field')
        await host.keyboard.press('Control+KeyA')
        await typeKeys(host, 'hidden-plan.md')
        t.log(`rename field: ${await host.evaluate(() => document.activeElement?.value)}`)
        await host.keyboard.press('Enter')
        await idle(host)
        t.log(`after Enter: ${await host.evaluate(() => [document.activeElement?.className, document.querySelector('[role=dialog], .ezco-mde-question')?.textContent?.slice(0, 200)].join(' / '))}`)
        await t.within(host, async () => (await vaultFiles(host)).includes('hidden-plan.md'), 10_000, 'the file renamed')
        t.log(`files: ${(await vaultFiles(host)).filter((f) => /secret|hidden/.test(f)).join(', ')}`)
        await host.keyboard.press('Escape')
        await idle(host)
        t.log(`host note now: ${(await markdownOf(host)).slice(-120)}`)
        await t.settled([host, peer], 15_000)
        await idle(peer)
        t.eq([...(await storeFiles(peer, 'secret')), ...(await storeFiles(peer, 'hidden-plan'))], [], 'nothing of the renamed file in the peer’s copy')
        t.expect(!(await bodyText(peer)).includes(words), 'the secret’s words are not drawn on the peer')
        await t.shots('renamed')
    },
})

// ------------------------------------------------------------------------------
// Item 4: the owner goes offline while two holders stay
// ------------------------------------------------------------------------------

scenarios.push({
    name: 'sc-accept-4-owner-offline-two-holders',
    open: 'by design: a link names its owner alone, and holders serve the holders they have met; a newcomer joins once the owner is back (m5-share-coverage.md, the offline answer)',
    tags: ['share', 'share-coverage', 'accept', 'live'],
    timeout: 180_000,
    async run(t) {
        const { host, peer, link } = await sharedPair(t, 'edit')
        const c = await t.side('carol')
        await joinByToolbar(c, link)
        t.step('the owner pastes a picture while all three are there')
        await freshLineAtEnd(host)
        await pasteImage(host, t)
        const picture = decodeURIComponent(await waitFor(host, async () => (await markdownOf(host)).match(/!\[[^\]]*\]\(([^)]+\.(?:png|svg))\)/)?.[1], 5000, 'the picture’s Markdown'))
        for (const p of [peer, c]) await t.within(p, () => storeHas(p, picture), 15_000, 'the picture on each holder')
        await t.shots('three')
        t.step('the owner goes offline (its page closed)')
        // The same tab to about:blank: the owner's device key is the tab's.
        const hostAt = host.url()
        await host.goto('about:blank')
        t.step('each holder types; the other sees it')
        const fromPeer = sentence('Holder')
        const fromC = sentence('Carol')
        await typeAt(peer, lastParagraph(peer), fromPeer)
        await t.within(c, async () => (await textOf(c)).includes(fromPeer.trim()), 20_000, 'the peer’s words on carol with the owner offline')
        await typeAt(c, lastParagraph(c), fromC)
        await t.within(peer, async () => (await textOf(peer)).includes(fromC.trim()), 20_000, 'carol’s words on the peer with the owner offline')
        t.log(`peer status: ${await statusOf(peer)}; carol status: ${await statusOf(c)}`)
        await t.shots('owner-offline')

        // Neighbour: a fourth person joins by the link while the owner is
        // offline; a holder serves it the note and the covered picture.
        t.step('dave joins by the link while the owner is offline')
        const d = await t.side('dave')
        await joinByToolbar(d, link, { timeout: 45_000 }).catch((e) => t.expect(false, `dave joins with the owner offline: ${e.message}`))
        await t.within(d, async () => (await textOf(d)).includes(fromC.trim()), 30_000, 'the holders’ words on dave')
        await t.within(d, () => storeHas(d, picture), 30_000, 'the covered picture served to dave by a holder')
        await t.shot(d, 'dave')

        // Neighbour: the owner comes back; the holders' words reach it.
        t.step('the owner comes back')
        const back = host
        await back.goto(hostAt)
        await waitFor(back, () => back.evaluate(() => !!window.editor?.storage?.testing), 60_000, 'the owner’s editor')
        await t.within(back, async () => {
            const text = await textOf(back)
            return text.includes(fromPeer.trim()) && text.includes(fromC.trim())
        }, 40_000, 'the holders’ words on the returning owner')
        await t.shot(back, 'owner-back')
    },
})

// ------------------------------------------------------------------------------
// Item 5: a note in two shares, all three typing at once
// ------------------------------------------------------------------------------

scenarios.push({
    name: 'sc-accept-5-two-shares-three-type-at-once',
    open: 'typing at once on two shares scrambles A’s keys into B’s line (m5-acceptance.md, share-coverage #2)',
    tags: ['share', 'share-coverage', 'accept', 'live'],
    timeout: 180_000,
    async run(t) {
        const { host, a, b } = await twoShares(t)
        const said = { host: sentence('Host'), a: sentence('Alpha'), b: sentence('Bravo') }
        const pages = { host, a, b }
        t.step('all three type at the same time, each on its own line')
        // Each first on a line of its own (clicks one after another), then
        // the three typings at once.
        for (const who of ['host', 'a', 'b']) {
            await typeAt(pages[who], pages[who].locator('.ezco-mde-body p').filter({ hasText: /\S/ }).nth(['host', 'a', 'b'].indexOf(who)), '')
        }
        await Promise.all(['host', 'a', 'b'].map((who) => typeKeys(pages[who], said[who])))
        for (const who of ['host', 'a', 'b']) {
            for (const other of ['host', 'a', 'b']) {
                if (other === who) continue
                await t.within(pages[other], async () => (await textOf(pages[other])).includes(said[who].trim()), 20_000, `${who}’s words on ${other}`)
            }
        }
        await converged(t, [host, a, b], 20_000)
        await t.shots('typed-at-once')

        // Neighbour: A's holder reloads; still live with both.
        t.step('A’s holder reloads and types again')
        await a.reload()
        await waitFor(a, () => a.evaluate(() => window.editor?.storage?.liveSession?.session?.ready === true), 60_000, 'A live again after the reload')
        const again = sentence('Again')
        await typeAt(a, lastWords(a), again)
        await t.within(b, async () => (await textOf(b)).includes(again.trim()), 20_000, 'A’s words on B after A’s reload')
        await t.within(host, async () => (await textOf(host)).includes(again.trim()), 20_000, 'A’s words on the host after A’s reload')
        await t.shots('after-reload')
    },
})

// Neighbour (a control): the same three typings at once on ONE share (the
// host and two holders of one link), to tell the bridge's part from live
// mode's own.
scenarios.push({
    name: 'sc-accept-5n-one-share-three-type-at-once',
    tags: ['share', 'share-coverage', 'accept', 'live'],
    timeout: 150_000,
    async run(t) {
        const { host, peer: a, link } = await sharedPair(t, 'edit')
        const b = await t.side('b')
        await joinByToolbar(b, link)
        await t.settled([host, a, b], 15_000)
        const said = { host: sentence('Host'), a: sentence('Alpha'), b: sentence('Bravo') }
        const pages = { host, a, b }
        t.step('all three type at the same time, each on its own line')
        for (const who of ['host', 'a', 'b']) {
            await typeAt(pages[who], pages[who].locator('.ezco-mde-body p').filter({ hasText: /\S/ }).nth(['host', 'a', 'b'].indexOf(who)), '')
        }
        await Promise.all(['host', 'a', 'b'].map((who) => typeKeys(pages[who], said[who])))
        for (const who of ['host', 'a', 'b']) {
            for (const other of ['host', 'a', 'b']) {
                if (other === who) continue
                await t.within(pages[other], async () => (await textOf(pages[other])).includes(said[who].trim()), 20_000, `${who}’s words on ${other}`)
            }
        }
        await t.settled([host, a, b], 20_000)
        await t.shots('typed-at-once')
    },
})

export { scenarios }
