// SPDX-License-Identifier: AGPL-3.0-only
// ==============================================================================
// Mission 4, stream self-reference (B6): a note that embeds itself, one matrix
// ==============================================================================
//
// The maintainer: "A document which references itself (i.e. has one or more
// inner `codeblock`'s open to itself, the current file) has always been
// possible, but never worked or led to expected behavior." The rule chosen
// (docs/agent-2026-10-26/m4-self-reference.md): a fence naming the note's own
// path (a *self-fence*) is a read-only window on the note's own Markdown, as
// the note holds it now; its body in the file is never read, never filled
// (one made here is written empty, one read is written back as read), and
// anything typed in it is dropped. Nesting stops there: the window shows the
// note's source as text.
//
// Each way a self-fence comes to be is a scenario: named in a fence's field
// (the file search), pasted with a body, a region of the note's own lines,
// read from the file, and arriving from a peer in a live share (both sides).
// Each records the window's text, the note's Markdown and the file on disk,
// then types into the window, saves, opens the note again, and checks the
// file did not eat itself or grow.
//
// Every wait is on exposed state (`idle`, `settled`, `drawn`, `fileOpen`,
// the test surface's `blocks.self`), never a sleep.

import { drawn, fileOpen, focusedFieldAnswered, frames, idle, markdownOf, openFile, sharedPair, statusOf, stateOf, typeAt, typeKeys, waitFor } from './lib.mjs'

// ------------------------------------------------------------------------------
// Helpers
// ------------------------------------------------------------------------------

const NOTE = 'sharing.md'
const fresh = () => Math.random().toString(36).slice(2, 7)

/** The sharing note's list items. */
const items = (page) => page.locator('.ezco-mde-body ol > li')

/** A new paragraph under the list: a click at the end of the last item,
 *  Enter twice (out of the list). */
async function paragraphUnderList(t, page) {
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
}

/** A real paste of `text` into the note (lib.mjs's `pasteIntoNote`, but
 *  waiting for the note's Markdown to change, not its size: a self-fence
 *  pasted empty in place of an empty paragraph is the same size). */
async function pasteIntoNote(page, text) {
    const before = await markdownOf(page)
    const ok = await page.evaluate((t) => navigator.clipboard.writeText(t).then(() => true, (e) => String(e)), text)
    if (ok !== true) throw new Error(`the clipboard refused the text: ${ok}`)
    await page.keyboard.press('Control+KeyV')
    await waitFor(page, async () => (await markdownOf(page)) !== before, 5000, 'the paste to arrive in the note')
    await idle(page)
}

/** The note's file on the page's own store (the vault's, or a joiner's
 *  share store): read, never acted on. */
const diskOf = (page, path = NOTE) => page.evaluate((p) => window.editor.storage.persistence.options.fs.readFile(p).then(String).catch(() => null), path)

/** Every fence window the page draws: its field and its code as drawn. */
const windowsOf = (page) => page.evaluate(() => [...document.querySelectorAll('.ezco-mde-body .cm-editor[data-fence]')].map((w) => ({
    field: w.querySelector('.cm-toolbar-input')?.value ?? null,
    self: w.hasAttribute('data-self-fence'),
    // CodeMirror's read-only state (a caret, keys dropped), or not editable at all.
    readOnly: w.querySelector('.cm-content')?.getAttribute('aria-readonly') === 'true' || w.querySelector('.cm-content')?.getAttribute('contenteditable') !== 'true',
    code: [...w.querySelectorAll('.cm-line')].map((l) => l.textContent).join('\n'),
})))

/** The window of the note's own path (`note`: the note's name now). */
const selfWindow = async (page, note = NOTE) => (await windowsOf(page)).find((w) => w.field === note || w.field?.startsWith(`${note}#`)) ?? null

/** How many times a fence naming the note opens in `text`. */
const selfFences = (text) => (text ?? '').split('\n').filter((line) => /^`{3,}sharing\.md(#\S*)?\s*$/.test(line)).length

/** What the page shows and keeps, logged: the window, the note, the file. */
async function record(t, page, when) {
    const win = await selfWindow(page)
    const md = await markdownOf(page)
    const disk = await diskOf(page)
    t.log(`${when}: window ${JSON.stringify(win && { ...win, code: `${win.code.length} chars, ${selfFences(win.code)} self-fence lines, starts ${JSON.stringify(win.code.slice(0, 60))}` })}; note ${md.length} chars with ${selfFences(md)} self-fences; disk ${disk?.length ?? 'none'} chars with ${selfFences(disk)} self-fences`)
    return { win, md, disk }
}

/** The window on the note shows the note's source (its heading and list),
 *  and holds the note's own fence only as its one line of text: the
 *  note did not eat itself. */
async function showsSource(t, page, who = 'the window') {
    await t.within(page, async () => {
        const win = await selfWindow(page)
        return !!win && win.code.includes('# Sharing a note, live') && win.code.includes('**Share it**')
    }, 10_000, `${who} to show the note’s Markdown`)
    const win = await selfWindow(page)
    t.expect(!!win?.self, `${who} is drawn as the note’s own window`)
    t.expect(!!win?.readOnly, `${who} is read-only`)
    t.eq(selfFences(win?.code), 1, `${who} holds the note’s own fence once, as a line of text (one level)`)
    return win
}

/** The note keeps its self-fence with no body, once; the file the same. */
async function keptEmpty(t, page, { body = '' } = {}) {
    const md = await markdownOf(page)
    t.eq(selfFences(md), 1, 'the note holds one self-fence')
    const fence = md.match(/^(`{3,})sharing\.md(#\S*)?\n([\s\S]*?)^\1$/m)
    t.eq(fence?.[3] ?? null, body, `the self-fence’s body in the note is ${body ? 'as read' : 'empty'}`)
}

/** Saved: the file is the note's Markdown, one self-fence in it. */
async function savedOnce(t, page) {
    await idle(page)
    // The file ends with a newline the editor's Markdown leaves off.
    await t.within(page, async () => (await diskOf(page))?.trimEnd() === (await markdownOf(page)).trimEnd(), 10_000, 'the file to be the note’s Markdown')
    t.eq(selfFences(await diskOf(page)), 1, 'the file holds one self-fence')
}

/** Click into the window's code and type: nothing reaches the note. */
async function typeIntoWindow(t, page, words) {
    const before = await markdownOf(page)
    const code = page.locator('.ezco-mde-body .cm-editor[data-self-fence] .cm-content').first()
    await code.scrollIntoViewIfNeeded()
    await code.click({ position: { x: 20, y: 8 } })
    await drawn(page)
    await typeKeys(page, words)
    await page.keyboard.press('Backspace')
    await drawn(page)
    await idle(page)
    const after = await markdownOf(page)
    t.expect(!after.includes(words.slice(0, -1)), 'nothing typed in the window reached the note')
    t.eq(after, before, 'the note is as it was')
    t.expect(!(await selfWindow(page))?.code.includes(words.slice(0, -1)), 'the window does not show what was typed')
}

/** Away and back: another note, then this one, from the title bar. */
async function reopen(page) {
    await openFile(page, 'test.md')
    await fileOpen(page, 'test.md')
    await openFile(page, NOTE)
    await fileOpen(page, NOTE)
}

// ------------------------------------------------------------------------------
// The scenarios
// ------------------------------------------------------------------------------

export const scenarios = []

// 1. Through the field's file search: "```" under the list, `sharing.md`
// typed in the fence's field, the note's own path chosen.
scenarios.push({
    name: 'sr-search-names-the-note',
    tags: ['self-reference', 'files'],
    async run(t) {
        const host = await t.host()
        await fileOpen(host, NOTE)
        await record(t, host, 'opened')
        t.step('a fence under the list, its field: sharing.md')
        await paragraphUnderList(t, host)
        await typeKeys(host, '```')
        await t.within(host, () => host.evaluate(() => !!document.activeElement?.classList.contains('cm-toolbar-input')), 5000, 'the fence’s field to take the focus')
        await typeKeys(host, NOTE)
        await focusedFieldAnswered(host)
        const rows = await host.evaluate(() => [...document.querySelectorAll('.cm-editor[data-fence] .cm-search-result-label')].map((r) => r.textContent))
        t.log(`rows offered: ${JSON.stringify(rows)}`)
        t.expect(rows.some((r) => r.trim() === NOTE), 'the note’s own path is offered')
        await t.shots('search')
        await host.keyboard.press('Enter')
        await idle(host)
        await drawn(host)
        await record(t, host, 'named')
        await showsSource(t, host)
        await keptEmpty(t, host)
        await t.shots('named')

        t.step('typed into the window')
        await typeIntoWindow(t, host, `self ${fresh()} typed`)
        await t.shots('typed')

        t.step('saved, opened again, twice: the file does not grow')
        await savedOnce(t, host)
        const first = await diskOf(host)
        await reopen(host)
        await record(t, host, 'reopened')
        await showsSource(t, host, 'the window, reopened')
        await savedOnce(t, host)
        await reopen(host)
        await record(t, host, 'reopened twice')
        t.eq((await diskOf(host))?.length, first?.length, 'the file is the same size after two opens')
        await keptEmpty(t, host)

        t.step('the window follows the note: words typed in the prose')
        const words = `prose ${fresh()} here`
        await typeAt(host, host.locator('.ezco-mde-body h1').first(), ` ${words}`)
        await idle(host)
        await t.within(host, async () => (await selfWindow(host))?.code.includes(words), 5000, 'the window to show the words typed in the note')
        await t.shots('follows')
    },
})

// 2. Pasted, with a body: "```sharing.md\n…\n```" into the note.
scenarios.push({
    name: 'sr-paste-with-a-body',
    tags: ['self-reference', 'paste'],
    async run(t) {
        const host = await t.host()
        await fileOpen(host, NOTE)
        t.step('pasted under the list: a self-fence holding text')
        await paragraphUnderList(t, host)
        const body = `pasted ${fresh()} body`
        await pasteIntoNote(host, `\`\`\`${NOTE}\n${body}\nsecond line\n\`\`\`\n`)
        await drawn(host)
        await record(t, host, 'pasted')
        await showsSource(t, host)
        await keptEmpty(t, host)
        t.expect(!(await markdownOf(host)).includes(body), 'the pasted body is dropped')
        await t.shots('pasted')
        t.step('typed into the window, saved, opened again')
        await typeIntoWindow(t, host, `paste ${fresh()} typed`)
        await savedOnce(t, host)
        const first = await diskOf(host)
        await reopen(host)
        await record(t, host, 'reopened')
        await showsSource(t, host, 'the window, reopened')
        await savedOnce(t, host)
        t.eq((await diskOf(host))?.length, first?.length, 'the file is the same size after an open')
        await t.shots('reopened')
    },
})

// 3. A region of the note's own lines: "```sharing.md#L5-L7" pasted.
scenarios.push({
    name: 'sr-region-of-the-note',
    tags: ['self-reference', 'region'],
    async run(t) {
        const host = await t.host()
        await fileOpen(host, NOTE)
        t.step('pasted under the list: a region fence of the note, lines 5-7')
        await paragraphUnderList(t, host)
        await pasteIntoNote(host, `\`\`\`${NOTE}#L5-L7\nold ${fresh()} lines\n\`\`\`\n`)
        await drawn(host)
        await record(t, host, 'pasted')
        await t.within(host, async () => (await selfWindow(host))?.code.startsWith('# Sharing a note, live'), 10_000, 'the window to show the note’s lines 5-7')
        const win = await selfWindow(host)
        t.expect(!!win?.self && !!win?.readOnly, 'the region window is the note’s own, read-only')
        t.eq(win?.code.split('\n').length, 3, 'three lines shown')
        t.eq(win?.field, `${NOTE}#L5-L7`, 'the field names the lines')
        await keptEmpty(t, host)
        await t.shots('region')
        t.step('typed into it, saved, opened again')
        await typeIntoWindow(t, host, `region ${fresh()} typed`)
        await savedOnce(t, host)
        const first = await diskOf(host)
        await reopen(host)
        await record(t, host, 'reopened')
        await savedOnce(t, host)
        t.eq((await diskOf(host))?.length, first?.length, 'the file is the same size after an open')
        t.expect((await selfWindow(host))?.code.startsWith('# Sharing a note, live'), 'the region shows the same lines after an open')
    },
})

// 4. Read from the file: a note on disk whose self-fence has a body (an
// older editor's, or another tool's). Shown as the source; the body kept
// as read, so opening the note rewrites nothing.
scenarios.push({
    name: 'sr-loaded-with-a-body',
    tags: ['self-reference', 'load'],
    async run(t) {
        const host = await t.host()
        await fileOpen(host, NOTE)
        t.step('a self-fence with a body pasted, then a body written into the file by another tool')
        // Setup through the file (another tool's write): the editor offers
        // no way to put a body in a self-fence, which is the point.
        const body = `kept ${fresh()} body`
        await host.evaluate(async ([p, b]) => {
            const fs = window.editor.storage.persistence.options.fs
            const text = String(await fs.readFile(p))
            await fs.writeFile(p, `${text.trimEnd()}\n\n\`\`\`${p}\n${b}\n\`\`\`\n`)
        }, [NOTE, body])
        await reopen(host)
        const disk = await diskOf(host)
        await record(t, host, 'loaded')
        await showsSource(t, host)
        await keptEmpty(t, host, { body: `${body}\n` })
        await idle(host)
        t.eq(await diskOf(host), disk, 'opening the note wrote nothing')
        await t.shots('loaded')
        t.step('typed into the window: nothing changes')
        await typeIntoWindow(t, host, `loaded ${fresh()} typed`)
        await idle(host)
        t.eq(await diskOf(host), disk, 'the file is as it was')
    },
})

// 5. A live share: the peer pastes a self-fence (with a body) into the
// shared note, and names one in a fence's field; both sides see a window
// on their own copy of the note, and nobody's file grows.
scenarios.push({
    name: 'sr-share-both-sides',
    tags: ['self-reference', 'live'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        await t.within(peer, async () => /\blive\b/.test((await statusOf(peer)) ?? ''), 20_000, 'the peer live')
        await t.within(peer, () => peer.evaluate(() => window.editor?.storage.liveSession?.session?.ready === true), 20_000, 'the live document')
        t.log(`peer's note: ${(await stateOf(peer))?.file.path}`)
        t.step('the peer pastes a self-fence with a body')
        await paragraphUnderList(t, peer)
        const body = `peer ${fresh()} body`
        await pasteIntoNote(peer, `\`\`\`${NOTE}\n${body}\n\`\`\`\n`)
        await t.settled([host, peer])
        await record(t, host, 'host after the paste')
        await record(t, peer, 'peer after the paste')
        await showsSource(t, peer, 'the peer’s window')
        await showsSource(t, host, 'the host’s window')
        await keptEmpty(t, peer)
        await keptEmpty(t, host)
        await t.shots('pasted')

        t.step('the peer types in the window: nothing reaches either side')
        await typeIntoWindow(t, peer, `peer ${fresh()} typed`)
        await t.settled([host, peer])
        await keptEmpty(t, host)

        t.step('the host types in the prose: both windows follow')
        const words = `host ${fresh()} prose`
        await typeAt(host, host.locator('.ezco-mde-body h1').first(), ` ${words}`)
        await t.settled([host, peer])
        await t.within(host, async () => (await selfWindow(host))?.code.includes(words), 5000, 'the host’s window to show the words')
        await t.within(peer, async () => (await selfWindow(peer))?.code.includes(words), 5000, 'the peer’s window to show the words')
        await t.shots('followed')

        t.step('the host’s file: one self-fence, empty')
        await t.within(host, async () => selfFences(await diskOf(host)) === 1 && (await diskOf(host)).includes(words), 10_000, 'the host’s file written with one self-fence')
        t.expect(!(await diskOf(host)).includes(body), 'no pasted body in the host’s file')
        await frames(host)
    },
})

// 6. A live share, the other way: the host names a fence for the note in
// its field (the search, live: a detached fence); the peer's copy shows the
// window on its own copy of the note.
scenarios.push({
    name: 'sr-share-host-names-the-note',
    tags: ['self-reference', 'live', 'files'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        await t.within(peer, async () => /\blive\b/.test((await statusOf(peer)) ?? ''), 20_000, 'the peer live')
        await t.within(peer, () => peer.evaluate(() => window.editor?.storage.liveSession?.session?.ready === true), 20_000, 'the live document')
        t.step('the host: a fence under the list, its field: sharing.md')
        await paragraphUnderList(t, host)
        await typeKeys(host, '```')
        await t.within(host, () => host.evaluate(() => !!document.activeElement?.classList.contains('cm-toolbar-input')), 5000, 'the fence’s field to take the focus')
        await typeKeys(host, NOTE)
        await focusedFieldAnswered(host)
        await host.keyboard.press('Enter')
        await t.settled([host, peer])
        await record(t, host, 'host named')
        await record(t, peer, 'peer sees')
        await showsSource(t, host, 'the host’s window')
        await showsSource(t, peer, 'the peer’s window')
        await keptEmpty(t, host)
        await keptEmpty(t, peer)
        t.eq((await stateOf(peer))?.blocks.self, 1, 'the peer’s test surface counts one self-fence')
        await t.shots('named')
        t.step('the peer types in the prose: both windows follow')
        const words = `peer ${fresh()} prose`
        await typeAt(peer, peer.locator('.ezco-mde-body h1').first(), ` ${words}`)
        await t.settled([host, peer])
        await t.within(host, async () => (await selfWindow(host))?.code.includes(words), 5000, 'the host’s window to show the words')
        await t.within(peer, async () => (await selfWindow(peer))?.code.includes(words), 5000, 'the peer’s window to show the words')
        await t.within(host, async () => selfFences(await diskOf(host)) === 1 && (await diskOf(host)).includes(words), 10_000, 'the host’s file written with one self-fence')
        await t.shots('followed')
    },
})

// ------------------------------------------------------------------------------
// Critic cases
// ------------------------------------------------------------------------------

// The note renamed, or saved as another name, from the title bar, with a
// self-fence in it: the fence still names the old path. Whatever the rule
// for that fence (it follows the note, or it is now an ordinary fence of
// the old file), the window must say what it is: drawn as the note's own
// window only while its field names the open note, in the session as after
// a reopen. Seen at c946cc04: the node view's `self` is fixed when it is
// made, and ProseMirror reuses a view for an equal node without calling
// `update`, so after the move the window still shows the new note's
// Markdown under the old name; reopened, the same fence is an ordinary one
// (Save as: the original's 649 chars read into the copy, 660 -> 1311;
// Rename: an empty `sharing.md` created in the vault).
//
// The lead's rule (fix round): a self-fence means "this note", so its name
// follows the note: after the move the fence names the new path, the
// Markdown written says so, the window stays the note's own, and nothing
// is read into the note or made at the old path. (The scenarios keep their
// names, from the critic's report.)
for (const how of ['Save as', 'Rename to']) scenarios.push({
    name: `sr-critic-${how === 'Save as' ? 'save-as' : 'rename'}-keeps-the-old-name`,
    tags: ['self-reference', 'critic'],
    async run(t) {
        const host = await t.host()
        await fileOpen(host, NOTE)
        t.step('a self-fence in the note, read from the file')
        await host.evaluate(async (p) => {
            const fs = window.editor.storage.persistence.options.fs
            await fs.writeFile(p, `${String(await fs.readFile(p)).trimEnd()}\n\n\`\`\`${p}\n\`\`\`\n`)
        }, NOTE)
        await reopen(host)
        await t.within(host, async () => (await stateOf(host))?.blocks.self === 1, 10_000, 'the window on the note')
        t.step(`${how} a new name, from the title bar`)
        const to = `moved-${fresh()}.md`
        await host.locator('.mac-titlebar .cm-toolbar-input').first().click()
        await host.keyboard.press('Control+KeyA')
        await typeKeys(host, to)
        await t.within(host, async () => (await stateOf(host))?.toolbar?.answered === to, 5000, 'the title bar to answer')
        const rows = await host.evaluate(() => [...document.querySelectorAll('.mac-titlebar .cm-search-result-label')].map((r) => r.textContent ?? ''))
        const at = rows.findIndex((r) => r.startsWith(how))
        t.expect(at >= 0, `a row "${how}" (${JSON.stringify(rows)})`)
        for (let i = 0; i < at; i++) await host.keyboard.press('ArrowDown')
        await host.keyboard.press('Enter')
        await fileOpen(host, to)
        await drawn(host)
        const consistent = async (when) => {
            const open = (await stateOf(host))?.file.path
            const wins = await windowsOf(host)
            t.log(`${when}: open ${open}; windows ${JSON.stringify(wins.map((w) => ({ field: w.field, self: w.self, chars: w.code.length })))}; note ${(await markdownOf(host)).length} chars`)
            for (const w of wins) t.eq(w.self, w.field === open, `${when}: the window named ${w.field} is drawn as the note’s own only if it names the open note (${open})`)
        }
        await consistent(`after ${how}`)
        const follows = async (when) => {
            const md = await markdownOf(host)
            const win = await selfWindow(host, to)
            t.expect(!!win?.self, `${when}: the window names the note’s new path (${to}) and is its own`)
            t.expect(!!win?.code.includes('# Sharing a note, live'), `${when}: the window shows the note’s Markdown`)
            t.eq(md.split('\n').filter((l) => l === '```' + to).length, 1, `${when}: the note’s self-fence names ${to}`)
            t.expect(!md.includes('```' + NOTE), `${when}: no fence names the old path`)
            t.eq(md.length < 900, true, `${when}: nothing read into the note (${md.length} chars)`)
        }
        await follows(`after ${how}`)
        await idle(host)
        await t.within(host, async () => (await diskOf(host, to))?.split('\n').filter((l) => l === '```' + to).length === 1, 10_000, `the file ${to} written naming itself`)
        if (how === 'Save as') {
            t.expect((await diskOf(host, NOTE))?.split('\n').filter((l) => l === '```' + NOTE).length === 1, `the original ${NOTE} still names itself`)
        } else {
            t.eq(await diskOf(host, NOTE), null, `no ${NOTE} made again at the old path`)
        }
        await t.shots('moved')
        // Away (to test.md, the old name too when it still exists) and back.
        await openFile(host, 'test.md')
        await fileOpen(host, 'test.md')
        await openFile(host, to)
        await fileOpen(host, to)
        await drawn(host)
        await consistent('reopened')
        await follows('reopened')
        if (how === 'Rename to') t.eq(await diskOf(host, NOTE), null, `still no ${NOTE} after the reopen`)
    },
})

// Fix round, item 2: a commenter's self-fence is a suggestion like any
// text, never a proposed file (`proposedFiles` skips the note's own path):
// no "new file" tag on either side, and the host's ✓ makes it the note's
// own window, writing no file but the note.
//
// Open: a commenter's *empty* fence (any, ```` ```zz-other.md ```` too) is
// suggested as an empty block, its fence lost, and accepted adds nothing;
// a self-fence is always empty (pasted, its body is dropped), so the ✓
// step fails on that, not on the rule. `proposedFiles` itself is checked
// in `live/proposed-files.test.ts`.
scenarios.push({
    name: 'sr-commenter-self-fence-is-no-proposed-file',
    tags: ['self-reference', 'live', 'suggest'],
    open: 'a commenter’s empty fence is suggested as an empty block and accepted as nothing (pre-existing, any empty fence; SESSION.md)',
    async run(t) {
        const { host, peer } = await sharedPair(t, 'comment')
        await t.within(peer, async () => /\blive\b/.test((await statusOf(peer)) ?? ''), 20_000, 'the peer live')
        await t.within(peer, () => peer.evaluate(() => window.editor?.storage.liveSession?.session?.ready === true), 20_000, 'the live document')
        t.step('the commenter pastes a self-fence under the list')
        await paragraphUnderList(t, peer)
        // A commenter's paste is a suggestion, not the note's text: waited
        // for on the host's side (below), not in the Markdown.
        const ok = await peer.evaluate((text) => navigator.clipboard.writeText(text).then(() => true, (e) => String(e)), `\`\`\`${NOTE}\n\`\`\`\n`)
        t.expect(ok === true, `the clipboard took the text (${ok})`)
        await peer.keyboard.press('Control+KeyV')
        await t.settled([host, peer])
        const controls = '.ezco-mde-body .ezco-mde-suggestion-controls .is-accept'
        await t.within(host, async () => (await host.locator(controls).count()) > 0, 10_000, 'the host to see the suggestion')
        const tags = (page) => page.evaluate(() => [...document.querySelectorAll('.ezco-mde-suggestion-fence-tag')].map((tag) => tag.textContent))
        t.eq(await tags(host), [], 'the host is offered no file for it')
        t.eq(await tags(peer), [], 'the commenter is shown no file for it')
        const title = await host.locator(controls).first().getAttribute('title')
        t.expect(!/file named/.test(title ?? ''), `the ✓ asks about no file (${title})`)
        await t.shots('suggested')
        t.step('the host accepts it')
        const before = await host.evaluate(() => window.editor.storage.persistence.options.fs.readDir('').then((entries) => entries.map(([name]) => name).sort()).catch(() => null))
        await host.locator(`${controls} >> visible=true`).first().click()
        await t.settled([host, peer])
        await showsSource(t, host, 'the host’s window')
        await showsSource(t, peer, 'the commenter’s window')
        await keptEmpty(t, host)
        const after = await host.evaluate(() => window.editor.storage.persistence.options.fs.readDir('').then((entries) => entries.map(([name]) => name).sort()).catch(() => null))
        t.eq(after, before, 'no file made in the host’s vault')
        await t.within(host, async () => selfFences(await diskOf(host)) === 1, 10_000, 'the host’s note written with the self-fence')
        await t.shots('accepted')
    },
})

// ==============================================================================
// Acceptance pass (2026-11-04): the item taken verbatim, as the maintainer
// ==============================================================================
//
// A second reader, who has not seen the code, does what the item says to
// try (the field's search, a paste with a body, a file with a body, a region,
// typing on both sides of the window, saving and reopening, Save as and
// Rename, a live share, nesting), then three neighbours a user would try
// next: two notes naming each other, a second window on the note in the same
// group ("+"), and the note named by a path spelt another way (`./sharing.md`).

/** "```" typed where the caret is, `name` typed in the fence's field, the
 *  list's answer logged, Enter. The rows offered, for the caller. */
async function fenceNamed(t, page, name) {
    await typeKeys(page, '```')
    await t.within(page, () => page.evaluate(() => !!document.activeElement?.classList.contains('cm-toolbar-input')), 5000, 'the fence’s field to take the focus')
    await typeKeys(page, name)
    await focusedFieldAnswered(page)
    const rows = await page.evaluate(() => [...document.querySelectorAll('.cm-editor[data-fence] .cm-search-result-label')].map((r) => r.textContent?.trim()))
    t.log(`rows offered for ${JSON.stringify(name)}: ${JSON.stringify(rows)}`)
    await page.keyboard.press('Enter')
    await idle(page)
    await drawn(page)
    return rows
}

/** The title bar: `to` typed, the row starting with `how` ("Save as",
 *  "Rename to") chosen with the arrows. */
async function moveNote(t, page, how, to) {
    await page.locator('.mac-titlebar .cm-toolbar-input').first().click()
    await page.keyboard.press('Control+KeyA')
    await typeKeys(page, to)
    await t.within(page, async () => (await stateOf(page))?.toolbar?.answered === to, 5000, 'the title bar to answer')
    const rows = await page.evaluate(() => [...document.querySelectorAll('.mac-titlebar .cm-search-result-label')].map((r) => r.textContent ?? ''))
    const at = rows.findIndex((r) => r.startsWith(how))
    if (at < 0) throw new Error(`no row "${how}" in ${JSON.stringify(rows)}`)
    for (let i = 0; i < at; i++) await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await fileOpen(page, to)
    await drawn(page)
}

/** A conflict notice drawn in the note ("Open your version"): none
 *  should come of a self-fence. */
const conflictShown = (page) => page.evaluate(() => [...document.querySelectorAll('.ezco-mde-conflict-button')].some((b) => b.getBoundingClientRect().height > 0))

/** Self-fence lines anywhere (in a quote or an item too). */
const nestedSelfFences = (text) => (text ?? '').split('\n').filter((l) => /^[>\s\d.]*`{3,}sharing\.md(#\S*)?\s*$/.test(l)).length

/** The sizes of `paths` on the page's store, logged with `when`. */
async function sizes(t, page, paths, when) {
    const out = {}
    for (const p of paths) out[p] = (await diskOf(page, p))?.length ?? null
    t.log(`${when}: ${JSON.stringify(out)}`)
    return out
}

/** Everything a person does in a self-fence's window: letters, Enter,
 *  select-all and Delete, a paste, Ctrl+Z. Nothing may reach the note,
 *  and the window keeps showing the note. */
async function abuseWindow(t, page, note = NOTE) {
    const before = await markdownOf(page)
    const code = page.locator('.ezco-mde-body .cm-editor[data-self-fence] .cm-content').first()
    await code.scrollIntoViewIfNeeded()
    await code.click({ position: { x: 30, y: 10 } })
    await drawn(page)
    const words = `win ${fresh()} keys`
    await typeKeys(page, words)
    await page.keyboard.press('Enter')
    await page.keyboard.press('Control+KeyA')
    await page.keyboard.press('Delete')
    await drawn(page)
    await page.evaluate((x) => navigator.clipboard.writeText(x).catch(() => null), `clip ${fresh()} pasted`)
    await page.keyboard.press('Control+KeyV')
    await page.keyboard.press('Control+KeyZ')
    await page.keyboard.press('Control+KeyZ')
    await drawn(page)
    await idle(page)
    const after = await markdownOf(page)
    t.eq(after, before, 'letters, Enter, Ctrl+A Delete, a paste and Ctrl+Z in the window leave the note as it was')
    const win = await selfWindow(page, note)
    t.expect(!!win?.code.includes('# Sharing a note, live'), 'the window still shows the note')
    t.expect(!win?.code.includes(words), 'the window does not show what was typed')
}

// --- The item ------------------------------------------------------------------

// Made through the field's search; the window follows the note; keys in the
// window are dropped; three opens and the file stays the same size.
scenarios.push({
    name: 'accept-sr-search-follow-drop-reopen',
    tags: ['self-reference', 'acceptance'],
    async run(t) {
        const host = await t.host()
        await fileOpen(host, NOTE)
        await sizes(t, host, [NOTE], 'opened')
        t.step('a fence under the list; "shar" in its field')
        await paragraphUnderList(t, host)
        await typeKeys(host, '```')
        await t.within(host, () => host.evaluate(() => !!document.activeElement?.classList.contains('cm-toolbar-input')), 5000, 'the fence’s field to take the focus')
        await typeKeys(host, 'shar')
        await focusedFieldAnswered(host)
        const rows = await host.evaluate(() => [...document.querySelectorAll('.cm-editor[data-fence] .cm-search-result-label')].map((r) => r.textContent?.trim()))
        t.log(`rows for "shar": ${JSON.stringify(rows)}`)
        t.expect(rows.some((r) => r?.startsWith(NOTE)), 'the note’s own path is offered (the stream chose support)')
        await t.shots('search')
        // The first row: what Enter takes, as a person presses it.
        const at = 0
        for (let i = 0; i < at; i++) await host.keyboard.press('ArrowDown')
        await host.keyboard.press('Enter')
        await idle(host)
        await drawn(host)
        t.log(`field after Enter: ${JSON.stringify((await windowsOf(host)).map((w) => w.field))}`)
        await showsSource(t, host)
        await keptEmpty(t, host)
        t.expect(!(await conflictShown(host)), 'no conflict notice')
        await t.shots('made')

        t.step('typed in a list item of the note: the window follows')
        const words = `item ${fresh()} words`
        await typeAt(host, items(host).first().locator('p'), ` ${words}`)
        await idle(host)
        await t.within(host, async () => (await selfWindow(host))?.code.includes(words), 5000, 'the window to show the words typed in the list')
        await t.shots('follows')

        t.step('keys in the window')
        await abuseWindow(t, host)
        await t.shots('keys-dropped')

        t.step('saved, then opened three times: the file never grows')
        await savedOnce(t, host)
        const first = (await diskOf(host))?.length
        for (let i = 1; i <= 3; i++) {
            await reopen(host)
            await showsSource(t, host, `the window, open ${i}`)
            await idle(host)
            t.eq((await diskOf(host))?.length, first, `the file’s size after open ${i}`)
        }
        await keptEmpty(t, host)
        t.expect((await diskOf(host))?.includes(words), 'the words typed in the list are in the file')
        await t.shots('reopened')
    },
})

// Pasted with a body, between two paragraphs of the paste (as a person copies
// a chunk of another note): the body dropped, the rest kept.
scenarios.push({
    name: 'accept-sr-paste-chunk-with-body',
    tags: ['self-reference', 'acceptance', 'paste'],
    async run(t) {
        const host = await t.host()
        await fileOpen(host, NOTE)
        await paragraphUnderList(t, host)
        const tag = fresh()
        const body = `old ${tag} body line`
        t.step('a chunk pasted: a paragraph, a self-fence with two lines, a paragraph')
        await pasteIntoNote(host, `Before ${tag} the fence.\n\n\`\`\`${NOTE}\n${body}\n# not a heading\n\`\`\`\n\nAfter ${tag} the fence.\n`)
        await drawn(host)
        await record(t, host, 'pasted')
        const md = await markdownOf(host)
        t.expect(md.includes(`Before ${tag} the fence.`) && md.includes(`After ${tag} the fence.`), 'the paragraphs around it kept')
        t.expect(!md.includes(body), 'the body dropped')
        await showsSource(t, host)
        await keptEmpty(t, host)
        await t.shots('pasted')
        await savedOnce(t, host)
        const first = (await diskOf(host))?.length
        await reopen(host)
        await reopen(host)
        await showsSource(t, host, 'the window, reopened twice')
        await idle(host)
        t.eq((await diskOf(host))?.length, first, 'the file’s size after two opens')
        await t.shots('reopened')
    },
})

// Loaded from a file with a body (another tool's write), then the note
// edited and saved: the body is written back as read, once, and opens
// after that never grow the file.
scenarios.push({
    name: 'accept-sr-loaded-body-then-edited',
    tags: ['self-reference', 'acceptance', 'load'],
    async run(t) {
        const host = await t.host()
        await fileOpen(host, NOTE)
        const body = `stale ${fresh()} copy\n# Sharing a note, live (stale)`
        await host.evaluate(async ([p, b]) => {
            const fs = window.editor.storage.persistence.options.fs
            await fs.writeFile(p, `${String(await fs.readFile(p)).trimEnd()}\n\n\`\`\`${p}\n${b}\n\`\`\`\n`)
        }, [NOTE, body])
        await reopen(host)
        await record(t, host, 'loaded')
        const win = await showsSource(t, host)
        // README: "its body is never shown nor filled".
        t.expect(!win?.code.includes('(stale)'), 'the stale body is not shown in the window (README: never shown)')
        await t.shots('loaded')
        t.step('the prose edited: saved with the body as read')
        const words = `edit ${fresh()} prose`
        await typeAt(host, host.locator('.ezco-mde-body h1').first(), ` ${words}`)
        await idle(host)
        await t.within(host, async () => (await diskOf(host))?.includes(words), 10_000, 'the edit saved')
        const disk = await diskOf(host)
        t.eq(disk?.split(body).length - 1, 1, 'the stale body is in the file once, as read')
        t.eq(selfFences(disk), 1, 'one self-fence in the file')
        const first = disk?.length
        await reopen(host)
        await reopen(host)
        await idle(host)
        t.eq((await diskOf(host))?.length, first, 'the file’s size after two opens')
        await t.shots('edited')
    },
})

// A region named in the field, typed (`sharing.md#L5-L7`).
scenarios.push({
    name: 'accept-sr-region-typed-in-field',
    tags: ['self-reference', 'acceptance', 'region'],
    async run(t) {
        const host = await t.host()
        await fileOpen(host, NOTE)
        await paragraphUnderList(t, host)
        await fenceNamed(t, host, `${NOTE}#L5-L7`)
        await record(t, host, 'named')
        const win = await selfWindow(host)
        t.eq(win?.field, `${NOTE}#L5-L7`, 'the field names the region')
        t.expect(!!win?.self && !!win?.readOnly, 'the region window is the note’s own, read-only')
        t.eq(win?.code.split('\n').length, 3, 'three lines')
        t.expect(!!win?.code.startsWith('# Sharing a note, live'), 'line 5 is the heading')
        await keptEmpty(t, host)
        await t.shots('region')
        t.step('typed in the heading: the region follows')
        const words = `head ${fresh()} words`
        await typeAt(host, host.locator('.ezco-mde-body h1').first(), ` ${words}`)
        await idle(host)
        await t.within(host, async () => (await selfWindow(host))?.code.split('\n')[0].includes(words), 5000, 'the region’s first line to show the words')
        await abuseWindow(t, host)
        await savedOnce(t, host)
        const first = (await diskOf(host))?.length
        await reopen(host)
        await idle(host)
        t.eq((await diskOf(host))?.length, first, 'the file’s size after an open')
        t.eq((await selfWindow(host))?.code.split('\n').length, 3, 'still three lines after an open')
        await t.shots('reopened')
    },
})

// Rename, then Save as from the renamed note, with a self-fence made in the
// field: the fence follows each time, the window keeps following typing.
scenarios.push({
    name: 'accept-sr-rename-then-save-as',
    tags: ['self-reference', 'acceptance', 'files'],
    async run(t) {
        const host = await t.host()
        await fileOpen(host, NOTE)
        await paragraphUnderList(t, host)
        await fenceNamed(t, host, NOTE)
        await showsSource(t, host)
        await savedOnce(t, host)
        const renamed = `renamed-${fresh()}.md`
        t.step(`Rename to ${renamed}`)
        await moveNote(t, host, 'Rename to', renamed)
        let md = await markdownOf(host)
        t.eq(md.split('\n').filter((l) => l === '```' + renamed).length, 1, 'the fence names the new path')
        t.expect(!!(await selfWindow(host, renamed))?.self, 'the window is the note’s own')
        const words = `renamed ${fresh()} words`
        await typeAt(host, host.locator('.ezco-mde-body h1').first(), ` ${words}`)
        await idle(host)
        await t.within(host, async () => (await selfWindow(host, renamed))?.code.includes(words), 5000, 'the window to follow after Rename')
        await t.shots('renamed')
        const copy = `copy-${fresh()}.md`
        t.step(`Save as ${copy}`)
        await moveNote(t, host, 'Save as', copy)
        md = await markdownOf(host)
        t.eq(md.split('\n').filter((l) => l === '```' + copy).length, 1, 'the copy’s fence names the copy')
        await idle(host)
        await t.within(host, async () => (await diskOf(host, copy))?.includes('```' + copy), 10_000, 'the copy written naming itself')
        const kept = await diskOf(host, renamed)
        t.expect(!!kept?.includes('```' + renamed) && !kept?.includes('```' + copy), 'the renamed note still names itself')
        t.eq(await diskOf(host, NOTE), null, `no ${NOTE} at the old path`)
        await sizes(t, host, [renamed, copy, NOTE], 'after Save as')
        const before = await sizes(t, host, [renamed, copy], 'before opens')
        await openFile(host, renamed)
        await fileOpen(host, renamed)
        await openFile(host, copy)
        await fileOpen(host, copy)
        await idle(host)
        const after = await sizes(t, host, [renamed, copy], 'after opens')
        t.eq(after, before, 'neither file grows when opened')
        t.expect(!!(await selfWindow(host, copy))?.self, 'the copy’s window is its own after an open')
        await t.shots('saved-as')
    },
})

// A live share made after the self-fence: the peer joins a note that already
// has one; the peer's keys in its window are dropped; each side types prose
// and both windows follow.
scenarios.push({
    name: 'accept-sr-live-joined-with-self-fence',
    tags: ['self-reference', 'acceptance', 'live'],
    async run(t) {
        const host = await t.host()
        await fileOpen(host, NOTE)
        await paragraphUnderList(t, host)
        await fenceNamed(t, host, NOTE)
        await showsSource(t, host, 'the host’s window')
        await savedOnce(t, host)
        const { peer } = await sharedPair(t, 'edit')
        await t.within(peer, async () => /\blive\b/.test((await statusOf(peer)) ?? ''), 20_000, 'the peer live')
        await t.settled([host, peer])
        await showsSource(t, peer, 'the peer’s window')
        await keptEmpty(t, peer)
        await t.shots('joined')
        t.step('the peer’s keys in its window')
        await abuseWindow(t, peer)
        await t.settled([host, peer])
        await keptEmpty(t, host)
        t.step('each side types prose: both windows follow')
        const hw = `host ${fresh()} live`
        await typeAt(host, host.locator('.ezco-mde-body h1').first(), ` ${hw}`)
        const pw = `peer ${fresh()} live`
        await typeAt(peer, items(peer).first().locator('p'), ` ${pw}`)
        await t.settled([host, peer])
        for (const [page, who] of [[host, 'host'], [peer, 'peer']]) {
            await t.within(page, async () => { const c = (await selfWindow(page))?.code ?? ''; return c.includes(hw) && c.includes(pw) }, 5000, `the ${who}’s window to show both sides’ words`)
            await keptEmpty(t, page)
        }
        await t.within(host, async () => { const d = await diskOf(host); return selfFences(d) === 1 && d.includes(hw) && d.includes(pw) }, 10_000, 'the host’s file: both words, one self-fence')
        await sizes(t, host, [NOTE], 'host file')
        await t.shots('followed')
    },
})

// Nesting: a self-fence in a quote and one in a list item, typed.
scenarios.push({
    name: 'accept-sr-nested-in-quote-and-item',
    tags: ['self-reference', 'acceptance', 'nesting'],
    async run(t) {
        const host = await t.host()
        await fileOpen(host, NOTE)
        t.step('a quote under the list, a self-fence in it')
        await paragraphUnderList(t, host)
        await typeKeys(host, '> ')
        await fenceNamed(t, host, NOTE)
        await t.shots('in-quote')
        t.step('a self-fence in the last list item (Shift+Enter is a line break; a new item instead)')
        await typeAt(host, items(host).last().locator('p'), '')
        await host.keyboard.press('Enter')
        await drawn(host)
        await fenceNamed(t, host, NOTE)
        await idle(host)
        const md = await markdownOf(host)
        t.log(`note: ${JSON.stringify(md.slice(-260))}`)
        const wins = (await windowsOf(host)).filter((w) => w.field === NOTE)
        t.eq(wins.length, 2, 'two windows on the note')
        t.expect(wins.every((w) => w.self && w.readOnly && w.code.includes('# Sharing a note, live')), 'both are the note’s own, read-only, showing it')
        t.eq(md.split('\n').filter((l) => /^[>\s\d.]*`{3,}sharing\.md\s*$/.test(l)).length, 2, 'the note holds two self-fences')
        // Empty: the closing fence on the line after the opening one.
        t.expect(md.includes('> ```sharing.md\n> ```'), 'the quote’s self-fence is written empty (no "> " line for a body)')
        t.expect(/^ +```sharing\.md\n +```$/m.test(md), 'the item’s self-fence is written empty (no blank line for a body)')
        await t.within(host, async () => nestedSelfFences(await diskOf(host)) === 2, 10_000, 'the file saved with both self-fences')
        t.expect(!(await conflictShown(host)), 'no conflict notice')
        const first = (await diskOf(host))?.length
        await reopen(host)
        await reopen(host)
        await idle(host)
        t.eq((await diskOf(host))?.length, first, 'the file’s size after two opens')
        t.eq((await windowsOf(host)).filter((w) => w.self).length, 2, 'two self windows after the opens')
        t.log(`file after the opens: ${JSON.stringify((await diskOf(host))?.slice(-200))}`)
        await t.shots('nested')
    },
})

// --- Neighbours ----------------------------------------------------------------

// N1. Two notes naming each other: a.md holds a fence of b.md, b.md one of
// a.md. Neither is a self-fence, but each window writes through to the other
// note: opened in turn, do the files grow?
scenarios.push({
    name: 'accept-sr-n-two-notes-name-each-other',
    tags: ['self-reference', 'acceptance', 'neighbour'],
    async run(t) {
        const host = await t.host()
        await fileOpen(host, NOTE)
        const a = `ping-${fresh()}.md`
        const b = `pong-${fresh()}.md`
        await host.evaluate(async ([a, b]) => {
            const fs = window.editor.storage.persistence.options.fs
            await fs.writeFile(a, `# Ping\n\nPing names pong.\n\n\`\`\`${b}\n\`\`\`\n`)
            await fs.writeFile(b, `# Pong\n\nPong names ping.\n\n\`\`\`${a}\n\`\`\`\n`)
        }, [a, b])
        const seen = []
        for (let i = 0; i < 3; i++) {
            for (const n of [a, b]) {
                await openFile(host, n)
                await fileOpen(host, n)
                await idle(host)
                seen.push(await sizes(t, host, [a, b], `opened ${n} (${i + 1})`))
            }
        }
        await t.shots('ping-pong')
        const last = seen.at(-1), mid = seen.at(-3)
        t.eq(last, mid, 'after a round, opening each again changes neither file')
        t.expect(Math.max(last[a], last[b]) < 400, `neither note holds the other many times (${JSON.stringify(last)})`)
    },
})

// N2. A second window on the note in the same group: "+" on the self-fence's
// tab bar, the region of the heading chosen in the new tab's field.
scenarios.push({
    name: 'accept-sr-n-plus-tab-second-window',
    tags: ['self-reference', 'acceptance', 'neighbour'],
    async run(t) {
        const host = await t.host()
        await fileOpen(host, NOTE)
        await paragraphUnderList(t, host)
        await fenceNamed(t, host, NOTE)
        const plus = host.locator('.ezco-mde-body .cm-editor[data-self-fence] .cm-toolbar-tab-add').first()
        t.expect(await plus.count() > 0, 'a "+" in the group')
        await plus.click()
        await t.within(host, () => host.evaluate(() => !!document.activeElement?.classList.contains('cm-toolbar-input')), 5000, 'the new tab’s field to take the focus')
        await typeKeys(host, `${NOTE}#L5-L7`)
        await focusedFieldAnswered(host)
        await host.keyboard.press('Enter')
        await idle(host)
        await drawn(host)
        const md = await markdownOf(host)
        t.log(`note tail: ${JSON.stringify(md.slice(-200))}`)
        t.eq(await host.locator('.ezco-mde-body .cm-toolbar-tab-close >> visible=true').count(), 2, 'one window with two tabs (two ×s drawn)')
        t.eq(selfFences(md), 2, 'two self-fences, side by side')
        t.expect(/```sharing\.md\n```\n\n?```sharing\.md#L5-L7\n```/.test(md), 'both empty, side by side')
        await t.shots('two-tabs')
        const shown = await selfWindow(host, `${NOTE}#L5-L7`)
        t.expect(!!shown?.self && shown?.code.split('\n').length === 3, 'the shown tab is the region, the note’s own')
        await t.within(host, async () => selfFences(await diskOf(host)) === 2, 10_000, 'the file saved with both')
        t.expect(!(await conflictShown(host)), 'no conflict notice')
        const first = (await diskOf(host))?.length
        await reopen(host)
        await idle(host)
        t.eq((await diskOf(host))?.length, first, 'the file’s size after an open')
        t.eq(selfFences(await diskOf(host)), 2, 'the file holds both')
        await t.shots('reopened')
    },
})

// N3. The note's path spelt another way: `./sharing.md`, pasted with a body.
// Either it is the note's own window, or at least the file does not take
// the note into itself on every open.
scenarios.push({
    name: 'accept-sr-n-dot-slash-path',
    tags: ['self-reference', 'acceptance', 'neighbour'],
    async run(t) {
        const host = await t.host()
        await fileOpen(host, NOTE)
        await paragraphUnderList(t, host)
        await pasteIntoNote(host, `\`\`\`./${NOTE}\nold ${fresh()} body\n\`\`\`\n`)
        await drawn(host)
        await idle(host)
        const wins = await windowsOf(host)
        t.log(`windows: ${JSON.stringify(wins.map((w) => ({ field: w.field, self: w.self, readOnly: w.readOnly, chars: w.code.length, start: w.code.slice(0, 40) })))}`)
        await t.shots('pasted')
        const sizesSeen = []
        for (let i = 0; i < 3; i++) {
            await reopen(host)
            await idle(host)
            sizesSeen.push((await diskOf(host))?.length)
        }
        t.log(`sizes over three opens: ${JSON.stringify(sizesSeen)}`)
        t.eq(new Set(sizesSeen).size, 1, 'the file does not grow from open to open')
        const md = await markdownOf(host)
        t.expect(md.length < 1500, `the note did not take itself in (${md.length} chars)`)
        await t.shots('reopened')
    },
})
