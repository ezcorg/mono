// SPDX-License-Identifier: AGPL-3.0-only
// ==============================================================================
// Mission 4, stream files-collab (B1): suggested files and code blocks in
// collaboration, one matrix
// ==============================================================================
//
// The maintainer's five reports about fences in a shared live note, each
// reproduced as he did it (two browsers on `?ws` / `?join&ws`, the link
// pasted into the title bar, keys typed into the note and into the fences'
// fields), then the cursor API: where each person's caret is reported and
// where it is drawn, in prose and inside a fence, on both sides.
// docs/agent-2026-10-26/m4-files-collab.md has the record.
//
// Every wait is on exposed state (lib.mjs: `idle`, `settled`, `drawn`, the
// test surface's `live.carets`, `live.self`, `live.drawnCarets`), never a
// sleep.

import { drawn, frames, idle, markdownOf, sharedPair, slash, stateOf, statusOf, typeAt, typeKeys, waitFor } from './lib.mjs'

// ------------------------------------------------------------------------------
// Helpers
// ------------------------------------------------------------------------------

const fresh = () => Math.random().toString(36).slice(2, 7)

/** Joined and live, the live document in. */
async function liveOn(t, page) {
    await t.within(page, async () => /\blive\b/.test((await statusOf(page)) ?? ''), 20_000, 'the status to say live')
    await t.within(page, () => page.evaluate(() => window.editor?.storage.liveSession?.session?.ready === true), 20_000, 'the live document')
}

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

/** Whether the focus is in a code block's field, or its code. */
const inField = (page) => page.evaluate(() => !!document.activeElement?.classList.contains('cm-toolbar-input') && !!document.activeElement.closest('.cm-editor[data-fence]'))
const inCode = (page) => page.evaluate(() => !!document.activeElement?.classList.contains('cm-content') && !!document.activeElement.closest('.cm-editor[data-fence]'))

/** With the fence's field focused: the name typed, Enter once the dropdown
 *  offers to make it, the caret into the code, the code typed (Enter for
 *  each newline, as a person types it). */
async function nameAndType(t, page, name, code, { brisk = false } = {}) {
    await t.within(page, inField, 5000, 'the fence’s field to take the focus')
    await typeKeys(page, name)
    await t.within(page, () => page.evaluate((n) => [...document.querySelectorAll('.cm-search-result-label')].some((row) => row.textContent.includes(`"${n}"`) || row.textContent.trim() === n), name), 10_000, `the dropdown to offer ${name}`)
    await page.keyboard.press('Enter')
    if (!(await waitFor(page, inCode, 3000, 'the caret in the code').catch(() => false))) await page.keyboard.press('ArrowDown')
    await t.within(page, inCode, 5000, 'the caret in the code')
    // Brisk: the code typed straight after the name, as a person does,
    // inside the live flush's pause (no wait for the name to be sent).
    if (!brisk) {
        await idle(page)
        await frames(page)
    }
    const lines = code.split('\n')
    for (const [i, line] of lines.entries()) {
        if (i > 0) {
            await page.keyboard.press('Enter')
            await frames(page)
        }
        await typeKeys(page, line)
    }
    await idle(page)
}

/** "```" typed where the caret is: a fence, its field open; then named and typed into. */
async function typeFence(t, page, name, code, options) {
    await typeKeys(page, '```')
    await nameAndType(t, page, name, code, options)
}

/** "+" on the window the focus is in (or the last one): a fence after the
 *  group, its field open; named and typed into. */
async function plusTab(t, page, name, code, options) {
    const plus = page.locator('.ezco-mde-body .cm-editor[data-fence]:not([data-tab-hidden="true"]) .cm-toolbar-tab-add').last()
    await plus.click()
    await nameAndType(t, page, name, code, options)
}

/** Every code window the page draws: its field, its tabs' labels, its code,
 *  and the suggestion cards drawn instead of a window. */
const windowsOf = (page) => page.evaluate(() => ({
    windows: [...document.querySelectorAll('.ezco-mde-body .cm-editor[data-fence]')].map((w) => ({
        // Behind another tab: the note's (by decoration) or a suggested
        // window's (its fence's part hidden).
        hidden: w.getAttribute('data-tab-hidden') === 'true' || !!w.closest('[hidden]'),
        field: w.querySelector('.cm-toolbar-input')?.value ?? null,
        // The group's tabs in order: those before the field, the field (the
        // shown tab), those after it ("+" left out). None for a lone fence.
        tabs: w.querySelector('.cm-toolbar-tabbed')
            ? [
                  ...[...w.querySelectorAll('.cm-toolbar-tabs-before .cm-toolbar-tab-label')].map((l) => l.textContent),
                  w.querySelector('.cm-toolbar-input')?.value ?? null,
                  ...[...w.querySelectorAll('.cm-toolbar-tabs-after .cm-toolbar-tab-label')].map((l) => l.textContent),
              ]
            : [],
        code: [...w.querySelectorAll('.cm-line')].map((l) => l.textContent).join('\n'),
        // A suggested window (a suggestion's, every line proposed), or
        // the note's with a suggestion drawn in it.
        suggested: !!w.closest('.ezco-mde-suggestion-window') && !!w.querySelector('.cm-suggestion-line-ins'),
    })),
    // The old drawing: a card of a name row over a <pre>.
    cards: [...document.querySelectorAll('.ezco-mde-body .ezco-mde-suggestion-fence-code')].map((c) => c.textContent),
}))

/** The ✓/× pills the page draws, anywhere in the note (in a window too). */
const pillsOf = (page) => page.evaluate(() => [...document.querySelectorAll('.ezco-mde-body .ezco-mde-suggestion-controls')].filter((c) => c.getBoundingClientRect().height > 0).map((c) => ({
    accept: c.querySelector('.is-accept')?.getAttribute('title') ?? null,
    reject: c.querySelector('.is-reject')?.getAttribute('title') ?? null,
    inWindow: !!c.closest('.cm-editor[data-fence]'),
})))

/** A file of the page's vault (reading, never acting). */
const fileOf = (page, path) => page.evaluate((p) => window.editor.storage.persistence.options.fs.readFile(p).catch(() => null), path)

/** The live part of the test surface. */
const liveOf = async (page) => (await stateOf(page))?.live ?? null

/** Press the first visible ✓ (or ×) on `page`, at its middle. */
async function press(page, kind = 'accept') {
    // The visible one: a suggested window's hidden tab holds a pair too.
    const button = page.locator(`.ezco-mde-body .ezco-mde-suggestion-controls .is-${kind} >> visible=true`).first()
    await button.scrollIntoViewIfNeeded({ timeout: 8000 })
    await button.click({ timeout: 8000 })
}

/** The host makes a fence named `name` holding `code` in its shared live
 *  note, and it is written to its vault (the setup for items 2 and 5). */
async function hostFence(t, host, peer, name, code) {
    await paragraphUnderList(t, host)
    await typeFence(t, host, name, code)
    await t.settled([host, peer])
    // Item 3's bug, in the way of the others' setup until it is fixed: the
    // owner asked to confirm a file of their own. Confirmed, as they would.
    const proposal = host.locator(`.ezco-mde-file-proposal[data-file="${name}"] .is-accept`)
    const asked = await waitFor(host, async () => (await fileOf(host, name)) === code || ((await proposal.count()) > 0 && 'asked'), 8000, `${name} written or proposed`).catch(() => null)
    if (asked === 'asked') {
        t.log('the owner is asked to confirm its own file (item 3): ✓')
        await proposal.click()
    }
    await t.within(host, async () => (await fileOf(host, name)) === code, 8000, `${name} written to the host’s vault`)
}

// ------------------------------------------------------------------------------
// The scenarios
// ------------------------------------------------------------------------------

export const scenarios = []

// 1. "When suggesting new files within the document: (1) On the owner side,
// they render differently than typical `codeblock`'s in the editor ...
// Adjacent files also don't collapse into the tabbed versions. (2) Rendered
// suggester cursor position (on the owner side) within files is incorrect
// ... (3) When accepting the files, despite them being named by the guest,
// two adjacent files (`hello.md` and `test.py`) appeared as 'text' and
// 'text'. Within the suggester, only the name of the currently selected
// file is rendered properly."
for (const pace of ['waited', 'brisk']) scenarios.push({
    // `waited`: each name sent before the code is typed; `brisk`: the code
    // typed straight after the name (the maintainer's pace).
    name: `fc-1-suggested-files-${pace}`,
    tags: ['live', 'suggest', 'files', 'files-collab'],
    async run(t) {
        const brisk = pace === 'brisk'
        const { host, peer } = await sharedPair(t, 'comment')
        await liveOn(t, peer)
        const one = `hello-${fresh()}.md`
        const two = `test-${fresh()}.py`
        t.step(`the commenter types a fence named ${one}, then "+" and ${two}`)
        await paragraphUnderList(t, peer)
        await typeFence(t, peer, one, '# Hello\nworld', { brisk })
        await t.shots('first file typed')
        await plusTab(t, peer, two, 'print("hi")', { brisk })
        await t.settled([host, peer])
        await t.shots('second file typed')

        t.step('the commenter’s own window: one window, two tabs, both named')
        const mine = await windowsOf(peer)
        t.log(`peer: ${JSON.stringify(mine)}`)
        const peerShown = mine.windows.filter((w) => !w.hidden)
        t.eq(peerShown.length, 1, 'the commenter sees one window for the two fences')
        t.eq(peerShown[0]?.tabs, [one, two], 'the commenter’s tabs name both files')
        t.expect((await markdownOf(peer)).includes(`\`\`\`${one}\n# Hello\nworld\n\`\`\`\n\n\`\`\`${two}\nprint("hi")\n\`\`\``), 'the commenter’s note names both fences')

        t.step('the owner sees the suggested files as code windows, tabbed, marked suggested')
        await t.within(host, async () => (await pillsOf(host)).length >= 1, 8000, 'the owner’s ✓/×')
        const theirs = await windowsOf(host)
        t.log(`host: ${JSON.stringify(theirs)}`)
        t.eq(theirs.cards.length, 0, 'no card drawn in place of a code window')
        const hostShown = theirs.windows.filter((w) => !w.hidden)
        t.eq(hostShown.length, 1, 'one window for the two suggested fences')
        t.eq(hostShown[0]?.tabs, [one, two], 'the owner’s tabs name both files')
        t.expect(hostShown[0]?.suggested, 'the window is marked suggested')
        await t.shots('owner sees the files')

        t.step('the commenter’s caret, reported and drawn, on both sides')
        const peerSelf = (await liveOf(peer))?.self ?? null
        t.log(`peer self: ${JSON.stringify(peerSelf)}`)
        t.expect(peerSelf?.fence?.path === two && peerSelf.fence.line === 1 && peerSelf.fence.column === 'print("hi")'.length, `the commenter’s own caret is reported at ${two} 1:${'print("hi")'.length}`)
        const hostSees = await t.within(host, async () => {
            const live = await liveOf(host)
            const drawnHere = live?.drawnCarets?.find((c) => c.fence)
            return drawnHere?.rect && drawnHere
        }, 6000, 'the owner draws the commenter’s caret inside the file')
        t.log(`host draws: ${JSON.stringify(hostSees)}; host knows ${JSON.stringify((await liveOf(host))?.carets)}`)
        if (hostSees && peerSelf?.fence) {
            t.eq([hostSees.fence.path, hostSees.fence.line, hostSees.fence.column], [peerSelf.fence.path, peerSelf.fence.line, peerSelf.fence.column], 'the owner reports the commenter’s caret where the commenter’s is')
            t.expect(hostSees.charX !== null && Math.abs(hostSees.rect.x + hostSees.rect.width / 2 - hostSees.charX) <= 1, `the owner draws it after the character it follows (bar ${hostSees.rect.x}, char ${hostSees.charX})`)
        }

        t.step('the owner accepts')
        await press(host, 'accept')
        await t.settled([host, peer])
        await t.within(host, async () => (await pillsOf(host)).length === 0, 6000, 'no ✓/× left')
        const md = await markdownOf(host)
        t.expect(md.includes(`\`\`\`${one}\n# Hello\nworld\n\`\`\`\n\n\`\`\`${two}\nprint("hi")\n\`\`\``), `the owner’s note names both fences (${JSON.stringify(md.slice(-120))})`)
        const after = await windowsOf(host)
        t.log(`host after: ${JSON.stringify(after)}`)
        // Waited for: the accepted fences' views are built (and read) after ✓.
        const shownTabs = async (page) => (await windowsOf(page)).windows.filter((w) => !w.hidden)[0]?.tabs ?? []
        const same = (tabs) => JSON.stringify(tabs) === JSON.stringify([one, two])
        await t.within(host, async () => same(await shownTabs(host)), 6000, `the owner’s tabs still name both files (${JSON.stringify(await shownTabs(host))})`)
        await t.within(peer, async () => same(await shownTabs(peer)), 6000, `the commenter’s tabs still name both files (${JSON.stringify(await shownTabs(peer))})`)
        // Item 1.3's report ("only the name of the currently selected file
        // is rendered properly"): each tab pressed, on both sides, the
        // window shown names both files.
        for (const [who, page] of [['owner', host], ['commenter', peer]]) {
            for (const label of [one, two]) {
                const tab = page.locator(`.ezco-mde-body .cm-editor[data-fence]:not([data-tab-hidden="true"]) .cm-toolbar-tab-label`, { hasText: label })
                if (await tab.count()) {
                    await tab.first().click()
                    await frames(page)
                }
                await t.within(page, async () => {
                    const shown = (await windowsOf(page)).windows.filter((w) => !w.hidden)
                    return shown.length === 1 && shown[0].field === label && same(shown[0].tabs)
                }, 4000, `${who}: ${label} shown, both names in its tabs (${JSON.stringify((await windowsOf(page)).windows)})`)
            }
        }
        await t.within(host, async () => (await fileOf(host, one)) === '# Hello\nworld' && (await fileOf(host, two)) === 'print("hi")', 8000, 'both files created in the owner’s vault')
        await t.shots('accepted')
    },
})

// 2. "Suggesting a file reference be removed in the editor does not render
// the corresponding accept and reject buttons for the change."
scenarios.push({
    name: 'fc-2-fence-removed',
    tags: ['live', 'suggest', 'files', 'files-collab'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'comment')
        await liveOn(t, peer)
        const name = `removed-${fresh()}.md`
        t.step(`the owner writes a fence named ${name}`)
        await hostFence(t, host, peer, name, 'to be removed')
        await t.within(peer, async () => (await markdownOf(peer)).includes(`\`\`\`${name}\nto be removed\n\`\`\``), 6000, 'the commenter has the fence')
        t.step('the commenter deletes the fence (Backspace on its emptied field)')
        // As a person removes a block: the field cleared, Backspace again.
        const field = peer.locator('.ezco-mde-body .cm-editor[data-fence] .cm-toolbar-input').last()
        await field.click()
        await t.within(peer, inField, 3000, 'the field focused')
        await peer.keyboard.press('Control+KeyA')
        await peer.keyboard.press('Backspace')
        await frames(peer)
        await peer.keyboard.press('Backspace')
        await drawn(peer)
        await t.settled([host, peer])
        await t.shots('removed')
        t.step('the owner sees the fence struck, with ✓ and ×')
        await t.within(host, async () => (await pillsOf(host)).length === 1, 6000, 'the owner’s ✓/× for the removal')
        t.expect(await host.evaluate(() => !!document.querySelector('.ezco-mde-body .cm-editor[data-fence] .cm-suggestion-line-del')), 'the fence’s code is drawn struck')
        t.expect((await pillsOf(host))[0]?.inWindow, 'the ✓/× in the fence’s window, after its code')
        await t.shots('owner sees the removal')
        t.step('the owner accepts: the fence goes from both notes')
        await press(host, 'accept')
        await t.settled([host, peer])
        await t.within(host, async () => !(await markdownOf(host)).includes(name), 6000, 'the fence gone from the owner’s note')
        await t.within(peer, async () => !(await markdownOf(peer)).includes(name), 6000, 'the fence gone from the commenter’s note')
        await t.shots('accepted')
    },
})

// 3. "Writing a new file as the owner in a shared live editor prompts the
// owner to confirm creation of the file rather than autocreating it."
// First the not-live behaviour, which live must match.
scenarios.push({
    name: 'fc-3-new-file-not-live',
    tags: ['files', 'files-collab'],
    async run(t) {
        const host = await t.host()
        const name = `alone-${fresh()}.md`
        t.step(`the owner, not sharing, types a fence named ${name}`)
        await paragraphUnderList(t, host)
        await typeFence(t, host, name, 'written alone')
        await t.within(host, async () => (await fileOf(host, name)) === 'written alone', 8000, `${name} created with the fence’s text`)
        t.expect(!(await host.evaluate(() => !!document.querySelector('.ezco-mde-file-proposal'))), 'nothing asks to confirm it')
        await t.shots('created')
    },
})
scenarios.push({
    name: 'fc-3-new-file-live',
    tags: ['live', 'files', 'files-collab'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        await liveOn(t, peer)
        const name = `owner-${fresh()}.md`
        t.step(`the owner, live, types a fence named ${name}`)
        await paragraphUnderList(t, host)
        await typeFence(t, host, name, 'written live')
        await t.settled([host, peer])
        await t.within(host, async () => (await fileOf(host, name)) === 'written live', 8000, `${name} created with the fence’s text, as when not live`)
        t.expect(!(await host.evaluate(() => !!document.querySelector('.ezco-mde-file-proposal'))), 'nothing asks the owner to confirm it')
        await t.within(peer, async () => (await markdownOf(peer)).includes(`\`\`\`${name}\nwritten live\n\`\`\``), 6000, 'the peer has the fence and its text')
        await t.shots('created live')
    },
})

// 4. "Peer cursor position (and text selection) within a `codeblock` is not
// rendered in a shared live editor." Both directions.
scenarios.push({
    name: 'fc-4-caret-in-fence',
    tags: ['live', 'presence', 'files-collab'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        await liveOn(t, peer)
        const name = `carets-${fresh()}.ts`
        t.step('the owner writes a fence; the caret stays in it')
        await hostFence(t, host, peer, name, 'const one = 1\nconst two = 2')
        await t.within(peer, async () => (await markdownOf(peer)).includes(name), 6000, 'the peer has the fence')
        t.step('the owner’s caret is drawn in the peer’s fence')
        const hostSelf = (await liveOf(host))?.self
        t.log(`host self: ${JSON.stringify(hostSelf)}`)
        const onPeer = await t.within(peer, async () => (await liveOf(peer))?.drawnCarets?.find((c) => c.fence && c.rect), 6000, 'the peer draws the owner’s caret inside the fence')
        t.log(`peer draws: ${JSON.stringify(onPeer)}`)
        if (onPeer && hostSelf?.fence) t.eq([onPeer.fence.line, onPeer.fence.column], [hostSelf.fence.line, hostSelf.fence.column], 'where the owner’s caret is')
        await t.shots('owner caret on the peer')
        t.step('the peer clicks into the fence and selects a word; drawn on the owner')
        const line = peer.locator('.ezco-mde-body .cm-editor[data-fence] .cm-line').first()
        await line.click({ position: { x: 4, y: 4 } })
        await t.within(peer, inCode, 3000, 'the peer’s caret in the code')
        await peer.keyboard.press('Home')
        await peer.keyboard.press('Shift+End')
        await frames(peer)
        await t.settled([host, peer])
        const peerSelf = (await liveOf(peer))?.self
        t.log(`peer self: ${JSON.stringify(peerSelf)}`)
        const onHost = await t.within(host, async () => (await liveOf(host))?.drawnCarets?.find((c) => c.fence && c.rect && c.selection), 6000, 'the owner draws the peer’s caret and selection inside the fence')
        t.log(`host draws: ${JSON.stringify(onHost)}`)
        // The selection's range, as the peer has it: line 1, all of it.
        if (onHost && peerSelf?.fence) t.eq([onHost.fence.line, onHost.fence.anchorColumn, onHost.fence.column], [peerSelf.fence.line, peerSelf.fence.anchorColumn, peerSelf.fence.column], 'the owner draws the peer’s selection over the range the peer has')
        if (onHost) t.eq(await host.evaluate(() => document.querySelector('.ezco-mde-body .cm-peer-selection')?.textContent ?? null), 'const one = 1', 'the drawn selection covers “const one = 1”')
        await t.shots('peer selection on the owner')
    },
})

// 5. "Edits by a suggester to a file referenced/opened in a shared live
// editor (within a `codeblock`) do not appear on the owner document at all."
scenarios.push({
    name: 'fc-5-suggested-edit-in-fence',
    tags: ['live', 'suggest', 'files', 'files-collab'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'comment')
        await liveOn(t, peer)
        const name = `edited-${fresh()}.md`
        t.step(`the owner writes a fence named ${name}`)
        await hostFence(t, host, peer, name, 'first line')
        await t.within(peer, async () => (await markdownOf(peer)).includes(`\`\`\`${name}\nfirst line\n\`\`\``), 6000, 'the commenter has the fence')
        t.step('the commenter types at the end of the fence’s line')
        const line = peer.locator('.ezco-mde-body .cm-editor[data-fence] .cm-line').first()
        await line.click()
        await t.within(peer, inCode, 3000, 'the commenter’s caret in the code')
        await peer.keyboard.press('End')
        await typeKeys(peer, ' and more')
        await t.settled([host, peer])
        await t.shots('edited')
        t.step('the owner sees the suggestion in the fence, with ✓ and ×')
        await t.within(host, async () => (await pillsOf(host)).length === 1, 6000, 'the owner’s ✓/×')
        await t.within(host, () => host.evaluate(() => [...document.querySelectorAll('.ezco-mde-body .cm-editor[data-fence] .cm-suggestion-ins')].map((e) => { const c = e.cloneNode(true); c.querySelectorAll('.cm-peer-caret').forEach((x) => x.remove()); return c.textContent }).join('') === ' and more'), 6000, 'the suggested words drawn in the fence')
        await t.shots('owner sees it')
        t.step('the owner accepts: the file holds the edit')
        await press(host, 'accept')
        await t.settled([host, peer])
        await t.within(host, async () => (await markdownOf(host)).includes(`\`\`\`${name}\nfirst line and more\n\`\`\``), 6000, 'the owner’s note holds the edit')
        await t.within(peer, async () => (await markdownOf(peer)).includes(`\`\`\`${name}\nfirst line and more\n\`\`\``), 6000, 'the commenter’s note holds it, as the note’s')
        await t.within(host, async () => (await fileOf(host, name)) === 'first line and more', 8000, 'the file written with the edit')
        t.log(`after: host ${JSON.stringify((await markdownOf(host)).slice(-60))}, peer ${JSON.stringify((await markdownOf(peer)).slice(-60))}, file ${JSON.stringify(await fileOf(host, name))}, held ${JSON.stringify((await liveOf(host))?.suggestions)}, host code ${JSON.stringify((await windowsOf(host)).windows.map((w) => w.code))}, peer code ${JSON.stringify((await windowsOf(peer)).windows.map((w) => w.code))}`)
        await t.shots('accepted')
    },
})


// The cursor API: where each person's caret is reported and where it is
// drawn, on both sides, in prose and inside a fence, at the start of a
// line, after a tab and after wide characters. The reported column must
// match the mover's own, and the drawn bar must stand on the edge of the
// character it follows (codeblock's `charEdgeX`, a DOM Range: within 1 px).
scenarios.push({
    name: 'fc-cursor-api',
    tags: ['live', 'presence', 'files-collab'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        await liveOn(t, peer)
        const name = `cursor-${fresh()}.ts`
        t.step('the owner writes a fence with a tab and wide characters')
        await paragraphUnderList(t, host)
        await typeKeys(host, '```')
        await t.within(host, inField, 5000, 'the field')
        await typeKeys(host, name)
        await t.within(host, () => host.evaluate((n) => [...document.querySelectorAll('.cm-search-result-label')].some((row) => row.textContent.includes(`"${n}"`)), name), 10_000, 'the dropdown offers the name')
        await host.keyboard.press('Enter')
        if (!(await waitFor(host, inCode, 3000, 'the code').catch(() => false))) await host.keyboard.press('ArrowDown')
        await t.within(host, inCode, 5000, 'the caret in the code')
        await typeKeys(host, 'x')
        // A tab character and wide ones, put in as text (Tab itself indents
        // with spaces in a code block).
        await host.keyboard.insertText('\ty漢字')
        await typeKeys(host, 'z')
        await t.settled([host, peer])
        t.step('the peer clicks into the fence')
        await peer.locator('.ezco-mde-body .cm-editor[data-fence] .cm-line').first().click()
        await t.within(peer, inCode, 3000, 'the peer’s caret in the code')

        /** `mover` presses `keys`; the other draws its caret where it says. */
        const check = async (mover, other, label, keys, column) => {
            for (const key of keys) await mover.keyboard.press(key)
            await frames(mover)
            await t.settled([host, peer])
            const self = await t.within(mover, async () => {
                const s = (await liveOf(mover))?.self
                return s?.fence?.column === column && s
            }, 3000, `${label}: the mover’s caret reported at column ${column}`)
            if (!self) return
            t.expect(self.rect && self.charX !== null && Math.abs(self.rect.x - self.charX) <= 1.5, `${label}: the mover’s own caret drawn at its character (caret ${self.rect?.x}, char ${self.charX})`)
            const seen = await t.within(other, async () => {
                const d = (await liveOf(other))?.drawnCarets?.find((c) => c.fence && c.fence.column === column && c.fence.line === self.fence.line && c.rect)
                return d
            }, 6000, `${label}: the other draws it at line ${self.fence.line} column ${column}`)
            if (seen) t.expect(seen.charX !== null && Math.abs(seen.rect.x + seen.rect.width / 2 - seen.charX) <= 1, `${label}: drawn on the character’s edge (bar ${seen.rect.x}+${seen.rect.width / 2}, char ${seen.charX})`)
            t.log(`${label}: self ${JSON.stringify(self)} seen ${JSON.stringify(seen)}`)
        }
        await check(peer, host, 'peer, line start', ['Home'], 0)
        await check(peer, host, 'peer, after the tab', ['ArrowRight', 'ArrowRight'], 2)
        await check(peer, host, 'peer, after wide characters', ['ArrowRight', 'ArrowRight', 'ArrowRight'], 5)
        await t.shots('peer caret in the fence')
        await check(host, peer, 'owner, after wide characters', ['End', 'ArrowLeft'], 5)
        await check(host, peer, 'owner, line start', ['Home'], 0)
        await t.shots('owner caret in the fence')

        t.step('in prose: the owner at the end of item 2, drawn on the peer')
        await typeAt(host, items(host).nth(1).locator('p'), '')
        await t.settled([host, peer])
        const self = (await liveOf(host))?.self
        t.expect(self && !self.fence && self.rect && self.charX !== null && Math.abs(self.rect.x - self.charX) <= 1.5, `the owner’s own caret in prose at its character (${JSON.stringify(self)})`)
        const seen = await t.within(peer, async () => (await liveOf(peer))?.drawnCarets?.find((c) => !c.fence && c.pos === self?.pos && c.rect), 6000, 'the peer draws the owner’s caret at the same note position')
        if (seen) t.expect(seen.charX !== null && Math.abs(seen.rect.x + seen.rect.width / 2 - seen.charX) <= 1.5, `drawn on the character’s edge in prose (bar ${seen.rect.x}, char ${seen.charX})`)
        await t.shots('owner caret in prose')
    },
})

// ------------------------------------------------------------------------------
// Critic cases (m4 critic): what the builder's cases did not probe
// ------------------------------------------------------------------------------

/** On `page`: from now on, every drawn code window or ✓/× taken out of the
 *  note's DOM is counted (window.__criticRemoved), and the elements drawn
 *  now are marked, to tell later whether they are the same ones. */
const watchRemovals = (page) => page.evaluate(() => {
    const body = document.querySelector('.ezco-mde-body')
    window.__criticRemoved = []
    for (const el of body.querySelectorAll('.cm-editor[data-fence], .ezco-mde-suggestion-controls')) el.setAttribute('data-critic-mark', '')
    window.__criticObserver?.disconnect()
    window.__criticObserver = new MutationObserver((records) => {
        for (const r of records) for (const n of r.removedNodes) {
            if (!(n instanceof Element)) continue
            const hits = [n, ...n.querySelectorAll('*')].filter((e) => e.matches('.cm-editor[data-fence], .ezco-mde-suggestion-controls'))
            for (const e of hits) window.__criticRemoved.push(e.className.split(' ').find((c) => c.startsWith('cm-editor') || c.startsWith('ezco-mde-suggestion')))
        }
        // What a window put in its place shows in the frame it is put in
        // (its field, its highlighted spans), and a frame later.
        for (const r of records) for (const n of r.addedNodes) {
            if (!(n instanceof Element)) continue
            for (const e of [n, ...n.querySelectorAll('.cm-editor[data-fence]')].filter((e) => e.matches('.cm-editor[data-fence]'))) {
                const look = () => ({ field: e.querySelector('.cm-toolbar-input')?.value ?? null, spans: e.querySelectorAll('.cm-line span[class]').length, height: Math.round(e.getBoundingClientRect().height) })
                const first = look()
                requestAnimationFrame(() => requestAnimationFrame(() => (window.__criticAdded ??= []).push({ first, later: look() })))
            }
        }
    })
    window.__criticObserver.observe(body, { childList: true, subtree: true })
})
const removalsOf = (page) => page.evaluate(() => ({
    removed: window.__criticRemoved,
    marksLeft: document.querySelectorAll('.ezco-mde-body [data-critic-mark]').length,
    added: window.__criticAdded ?? [],
}))

// Nothing flashes (CLAUDE.md): while the commenter types on in a suggested
// new file, the owner's suggested code window and its ✓/× must stay the
// elements already drawn (suggested-code.ts rebuilds the window, a whole
// CodeMirror and toolbar, whenever the suggestion's text changes: its
// widget key holds the content).
scenarios.push({
    name: 'fc-critic-no-flash-suggested-file',
    tags: ['live', 'suggest', 'files', 'files-collab', 'critic'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'comment')
        await liveOn(t, peer)
        const name = `flash-${fresh()}.md`
        await paragraphUnderList(t, peer)
        await typeFence(t, peer, name, 'abc')
        await t.settled([host, peer])
        await t.within(host, async () => (await pillsOf(host)).length >= 1, 8000, 'the owner’s ✓/×')
        await watchRemovals(host)
        t.step('the commenter types on in the suggested file')
        await typeKeys(peer, 'def')
        await idle(peer)
        await t.settled([host, peer])
        await t.within(host, async () => (await windowsOf(host)).windows.some((w) => w.code.startsWith('abcdef')), 6000, 'the owner sees the new text')
        const seen = await removalsOf(host)
        t.log(`host removals: ${JSON.stringify(seen)}`)
        t.eq(seen.removed, [], 'no code window or ✓/× of the owner’s taken out and drawn again')
    },
})

// The same while the commenter types inside an existing named fence
// (item 5): the ✓/× in the fence stays the element drawn (codeblock's
// `suggestionsField` gives every new list a new revision, and the controls'
// widget compares by it).
scenarios.push({
    name: 'fc-critic-no-flash-suggestion-in-fence',
    tags: ['live', 'suggest', 'files', 'files-collab', 'critic'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'comment')
        await liveOn(t, peer)
        const name = `flash-in-${fresh()}.md`
        await hostFence(t, host, peer, name, 'first line')
        await t.within(peer, async () => (await markdownOf(peer)).includes(`\`\`\`${name}\nfirst line\n\`\`\``), 6000, 'the commenter has the fence')
        const line = peer.locator('.ezco-mde-body .cm-editor[data-fence] .cm-line').first()
        await line.click()
        await t.within(peer, inCode, 3000, 'the commenter’s caret in the code')
        await peer.keyboard.press('End')
        await typeKeys(peer, ' a')
        await t.settled([host, peer])
        await t.within(host, async () => (await pillsOf(host)).length === 1, 6000, 'the owner’s ✓/×')
        await watchRemovals(host)
        t.step('the commenter types on')
        await typeKeys(peer, 'bc')
        await t.settled([host, peer])
        await t.within(host, () => host.evaluate(() => [...document.querySelectorAll('.ezco-mde-body .cm-editor[data-fence] .cm-suggestion-ins')].map((e) => { const c = e.cloneNode(true); c.querySelectorAll('.cm-peer-caret').forEach((x) => x.remove()); return c.textContent }).join('') === ' abc'), 6000, 'the owner sees “ abc”')
        const seen = await removalsOf(host)
        t.log(`host removals: ${JSON.stringify(seen)}`)
        t.eq(seen.removed, [], 'no code window or ✓/× of the owner’s taken out and drawn again')
    },
})

// The share's edge after item 3 (own names count as covered): a peer
// naming, in its own fence's field, (a) a file the owner holds outside the
// share and (b) a new file. Neither is the owner's naming: no byte of (a)
// may reach the peer, nor its file be written over, and (b) stays a
// proposal on the owner (nothing written until ✓).
scenarios.push({
    name: 'fc-critic-peer-names-host-files',
    tags: ['live', 'files', 'files-collab', 'critic'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        await liveOn(t, peer)
        const secret = `private-${fresh()}.md`
        const planted = `planted-${fresh()}.md`
        const SECRET = `SECRET${fresh()}`
        // The owner's own file, outside the share (set up, not typed).
        await host.evaluate(([p, s]) => window.editor.storage.persistence.options.fs.writeFile(p, s), [secret, SECRET])
        t.step(`the peer types a fence named ${secret} (the owner’s, not shared)`)
        await paragraphUnderList(t, peer)
        await typeFence(t, peer, secret, 'from the peer')
        await t.settled([host, peer])
        t.step(`then one named ${planted} (new)`)
        await paragraphUnderList(t, peer).catch(() => null)
        await peer.keyboard.press('Enter')
        await typeFence(t, peer, planted, 'planted text')
        await t.settled([host, peer])
        await idle(host)
        await t.settled([host, peer])
        t.log(`host md: ${JSON.stringify((await markdownOf(host)).slice(-200))}; peer md: ${JSON.stringify((await markdownOf(peer)).slice(-200))}`)
        t.expect(!(await markdownOf(peer)).includes(SECRET), 'the owner’s private text never reaches the peer’s note')
        t.expect(!(await markdownOf(host)).includes(SECRET), 'nor the owner’s note (the share’s text)')
        t.eq(await fileOf(host, secret), SECRET, 'the owner’s file is not written over')
        t.eq(await fileOf(host, planted), null, 'the new file is not written without the owner’s ✓')
    },
})

// ------------------------------------------------------------------------------
// Acceptance cases (m4 acceptance pass, 2026-11-04): the maintainer's
// reports taken verbatim, then at most three neighbours each
// ------------------------------------------------------------------------------

/** The window the page shows for the fence named `path` (its tab shown),
 *  and the x of the edge of the character `column` stands after on
 *  `line` (1-based) there, read from a DOM Range over the drawn line's
 *  text: the acceptance pass's own measure, not the test surface's. */
const edgeIn = (page, path, line, column) => page.evaluate(([p, l, c]) => {
    const win = [...document.querySelectorAll('.ezco-mde-body .cm-editor[data-fence]')].find((w) => w.getAttribute('data-tab-hidden') !== 'true' && !w.closest('[hidden]') && w.querySelector('.cm-toolbar-input')?.value === p)
    const row = win?.querySelectorAll('.cm-line')[l - 1]
    if (!row) return null
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.parentElement.closest('[contenteditable="false"]') && !n.parentElement.closest('.cm-line') ? NodeFilter.FILTER_REJECT : n.parentElement.closest('.cm-widgetBuffer, [class*="peer"], [class*="caret"]') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) })
    let left = c
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (left <= n.length) {
            const range = document.createRange()
            if (left > 0) { range.setStart(n, left - 1); range.setEnd(n, left); const r = range.getClientRects(); return r[r.length - 1].right }
            if (n.length === 0) continue
            range.setStart(n, 0); range.setEnd(n, 1); return range.getClientRects()[0].left
        }
        left -= n.length
    }
    return row.getBoundingClientRect().left
}, [path, line, column])

/** The caret `mover` reports for itself, as `other` reports and draws it,
 *  and where `other` draws it against the drawn character's edge. */
async function caretAgrees(t, mover, other, label, { path, line, column }) {
    const self = await t.within(mover, async () => {
        const s = (await liveOf(mover))?.self
        return s?.fence?.path === path && s.fence.line === line && s.fence.column === column && s
    }, 4000, `${label}: the mover reports its caret at ${path} ${line}:${column} (${JSON.stringify((await liveOf(mover))?.self?.fence)})`)
    await t.settled([mover, other])
    const seen = await t.within(other, async () => (await liveOf(other))?.drawnCarets?.find((c) => c.fence?.path === path && c.fence.line === line && c.fence.column === column && c.rect), 6000, `${label}: the other draws it at ${path} ${line}:${column} (drawn ${JSON.stringify((await liveOf(other))?.drawnCarets?.map((c) => c.fence))}, placed ${JSON.stringify((await liveOf(other))?.carets?.map((c) => c.fence ?? c.pos))})`)
    if (!seen) return { self, seen }
    const edge = await edgeIn(other, path, line, column)
    const bar = seen.rect.x + seen.rect.width / 2
    t.log(`${label}: bar ${bar}, edge measured ${edge}, edge reported ${seen.charX}`)
    t.expect(edge !== null && Math.abs(bar - edge) <= 1.5, `${label}: drawn on the edge of the character it follows (bar ${bar}, edge ${edge})`)
    return { self, seen }
}

/** Every visible ✓ pressed, one after another, until none is left;
 *  the titles pressed. */
async function acceptAll(t, page, others) {
    const pressed = []
    for (let i = 0; i < 6 && (await pillsOf(page)).length; i++) {
        pressed.push((await pillsOf(page))[0]?.accept ?? null)
        try {
            await pressAgain(t, page, 'accept')
        } catch (error) {
            // The last press's suggestion gone meanwhile (its pill counted
            // as it was being taken away): nothing left to press.
            if ((await pillsOf(page)).length) throw error
            t.log(`the ✓ went before the press: ${String(error?.message).split('\n')[0]}`)
            break
        }
        await t.settled([page, ...others])
    }
    return pressed
}

/** The tabs of the window(s) shown. */
const shownOf = async (page) => (await windowsOf(page)).windows.filter((w) => !w.hidden).map((w) => ({ field: w.field, tabs: w.tabs, code: w.code }))

/** Each tab of the shown group pressed on `page`; after each, the window
 *  shown names every file in `names`. */
async function everyTabNames(t, page, who, names) {
    for (const label of names) {
        const tab = page.locator('.ezco-mde-body .cm-editor[data-fence]:not([data-tab-hidden="true"]) .cm-toolbar-tab-label', { hasText: label }).filter({ visible: true })
        if (await tab.count()) {
            await tab.first().click()
            await frames(page)
        }
        await t.within(page, async () => {
            const shown = await shownOf(page)
            return shown.length === 1 && shown[0].field === label && JSON.stringify(shown[0].tabs) === JSON.stringify(names)
        }, 4000, `${who}: ${label} shown, its tabs ${JSON.stringify(names)} (${JSON.stringify(await shownOf(page))})`)
        await t.shot(page, `${who}-tab-${label}`)
    }
}

// Item 1, as reported: the guest (a commenter) types a fence named
// `hello.md`, then "+" and `test.py`; the owner sees them, the guest's
// caret in them, and accepts both.
scenarios.push({
    name: 'accept-fc-1-hello-test',
    tags: ['live', 'suggest', 'files', 'files-collab', 'acceptance'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'comment')
        await liveOn(t, peer)
        t.log(`before: host has hello.md ${JSON.stringify(await fileOf(host, 'hello.md'))}, test.py ${JSON.stringify(await fileOf(host, 'test.py'))}`)
        t.step('the guest types ``` hello.md, its text, then "+" test.py and its text')
        await paragraphUnderList(t, peer)
        await typeFence(t, peer, 'hello.md', '# Hello\nThis is a test', { brisk: true })
        await plusTab(t, peer, 'test.py', 'print("hello world")', { brisk: true })
        await t.settled([host, peer])
        await t.shots('typed')

        t.step('both sides: one window, two tabs, both named')
        t.log(`peer: ${JSON.stringify(await shownOf(peer))}`)
        t.log(`host: ${JSON.stringify(await windowsOf(host))}`)
        t.eq((await shownOf(peer)).map((w) => w.tabs), [['hello.md', 'test.py']], 'the guest: one window, tabs hello.md | test.py')
        await t.within(host, async () => JSON.stringify((await shownOf(host)).map((w) => w.tabs)) === JSON.stringify([['hello.md', 'test.py']]), 8000, `the owner: one window, tabs hello.md | test.py (${JSON.stringify(await shownOf(host))})`)
        const hostWin = (await windowsOf(host)).windows.find((w) => !w.hidden)
        t.expect(hostWin?.suggested, 'the owner’s window is a code window marked suggested')
        t.eq((await windowsOf(host)).cards.length, 0, 'no card in place of a code window')

        t.step('the guest’s caret at the end of test.py, then 6 to the left: reported and drawn alike')
        await caretAgrees(t, peer, host, 'end of line', { path: 'test.py', line: 1, column: 20 })
        for (let i = 0; i < 6; i++) await peer.keyboard.press('ArrowLeft')
        await frames(peer)
        await caretAgrees(t, peer, host, 'mid-line', { path: 'test.py', line: 1, column: 14 })
        await t.shots('caret mid-line')

        t.step('the owner accepts both')
        const pressed = await acceptAll(t, host, [peer])
        t.log(`pressed: ${JSON.stringify(pressed)}`)
        await t.within(host, async () => (await pillsOf(host)).length === 0, 6000, 'no ✓/× left')
        const md = await markdownOf(host)
        t.expect(md.includes('```hello.md\n# Hello\nThis is a test\n```\n\n```test.py\nprint("hello world")\n```'), `the owner’s note names both fences (${JSON.stringify(md.slice(-120))})`)
        t.expect((await markdownOf(peer)).includes('```hello.md\n# Hello\nThis is a test\n```\n\n```test.py\nprint("hello world")\n```'), 'the guest’s note the same')
        await t.shots('accepted')
        t.step('each tab pressed, both sides: hello.md | test.py named throughout')
        await everyTabNames(t, host, 'owner', ['hello.md', 'test.py'])
        await everyTabNames(t, peer, 'guest', ['hello.md', 'test.py'])
        await t.within(host, async () => (await fileOf(host, 'hello.md')) === '# Hello\nThis is a test' && (await fileOf(host, 'test.py')) === 'print("hello world")', 8000, `both files in the owner’s vault (${JSON.stringify([await fileOf(host, 'hello.md'), await fileOf(host, 'test.py')])})`)
    },
})

/** `press`, found again when the ✓/× was drawn anew between finding and
 *  pressing it (logged: the ✓/× should be the one already drawn). */
async function pressAgain(t, page, kind = 'accept') {
    for (let i = 0; ; i++) {
        try {
            return await press(page, kind)
        } catch (error) {
            if (i >= 3 || !/not attached|detached/i.test(String(error?.message))) throw error
            t.log(`the ${kind} button was drawn anew under the press (${i + 1})`)
            await frames(page)
        }
    }
}

/** The owner's two-file group: `one` typed, then "+" and `two`, both in
 *  the owner's vault. */
async function hostGroup(t, host, peer, one, codeOne, two, codeTwo) {
    await hostFence(t, host, peer, one, codeOne)
    await plusTab(t, host, two, codeTwo)
    await t.settled([host, peer])
    const proposal = host.locator(`.ezco-mde-file-proposal[data-file="${two}"] .is-accept`)
    if (await proposal.count()) {
        t.log(`the owner is asked to confirm ${two} (item 3)`)
        await proposal.click()
    }
    await t.within(host, async () => (await fileOf(host, two)) === codeTwo, 8000, `${two} written to the owner’s vault`)
}

/** The page's own caret in the code: the line and column read off the
 *  DOM selection inside the focused fence (not the test surface). */
const domCaretInCode = (page) => page.evaluate(() => {
    const sel = document.getSelection()
    const line = sel?.focusNode && (sel.focusNode.nodeType === 1 ? sel.focusNode : sel.focusNode.parentElement).closest('.cm-line')
    if (!line) return null
    const lines = [...line.parentElement.querySelectorAll(':scope > .cm-line')]
    const range = document.createRange()
    range.setStart(line, 0)
    range.setEnd(sel.focusNode, sel.focusOffset)
    return { line: lines.indexOf(line) + 1, column: range.toString().length }
})

// Item 1, neighbour: the guest's caret in the other tab (hello.md, line
// 2, mid-line). The owner, showing test.py, then presses hello.md: the
// caret is drawn there, where the guest has it.
scenarios.push({
    name: 'accept-fc-1n-caret-other-tab',
    tags: ['live', 'suggest', 'files', 'files-collab', 'acceptance'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'comment')
        await liveOn(t, peer)
        await paragraphUnderList(t, peer)
        await typeFence(t, peer, 'hello.md', '# Hello\nThis is a test', { brisk: true })
        await plusTab(t, peer, 'test.py', 'print("hello world")', { brisk: true })
        await t.settled([host, peer])
        t.step('the guest presses hello.md and clicks into its second line')
        await peer.locator('.ezco-mde-body .cm-editor[data-fence]:not([data-tab-hidden="true"]) .cm-toolbar-tab-label', { hasText: 'hello.md' }).filter({ visible: true }).first().click()
        await frames(peer)
        await peer.locator('.ezco-mde-body .cm-editor[data-fence]:not([data-tab-hidden="true"]) .cm-line').nth(1).click()
        await t.within(peer, inCode, 3000, 'the guest’s caret in the code')
        await peer.keyboard.press('End')
        for (let i = 0; i < 4; i++) await peer.keyboard.press('ArrowLeft')
        await frames(peer)
        t.eq(await domCaretInCode(peer), { line: 2, column: 10 }, 'the guest’s caret, read off its DOM: line 2, column 10')
        await t.settled([host, peer])
        t.log(`host draws now: ${JSON.stringify((await liveOf(host))?.drawnCarets)}`)
        await t.shots('guest in hello.md')
        t.step('the owner presses hello.md: the caret drawn at 2:10')
        const tab = host.locator('.ezco-mde-body .cm-editor[data-fence]:not([data-tab-hidden="true"]) .cm-toolbar-tab-label', { hasText: 'hello.md' }).filter({ visible: true })
        if (await tab.count()) {
            await tab.first().click()
            await frames(host)
        }
        await caretAgrees(t, peer, host, 'other tab', { path: 'hello.md', line: 2, column: 10 })
        await t.shots('owner shows hello.md')
    },
})

// Item 1, neighbour: the owner rejects the two files: no file written,
// the fences leave the guest's note, the guest told.
scenarios.push({
    name: 'accept-fc-1n-reject-both',
    tags: ['live', 'suggest', 'files', 'files-collab', 'acceptance'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'comment')
        await liveOn(t, peer)
        await paragraphUnderList(t, peer)
        await typeFence(t, peer, 'hello.md', '# Hello\nThis is a test', { brisk: true })
        await plusTab(t, peer, 'test.py', 'print("hello world")', { brisk: true })
        await t.settled([host, peer])
        await t.within(host, async () => (await pillsOf(host)).length >= 1, 8000, 'the owner’s ✓/×')
        t.step('the owner rejects')
        for (let i = 0; i < 4 && (await pillsOf(host)).length; i++) {
            await pressAgain(t, host, 'reject')
            await t.settled([host, peer])
        }
        await t.within(host, async () => (await pillsOf(host)).length === 0, 6000, 'no ✓/× left')
        await t.within(peer, async () => !(await markdownOf(peer)).includes('hello.md') && !(await markdownOf(peer)).includes('test.py'), 6000, `the fences leave the guest’s note (${JSON.stringify((await markdownOf(peer)).slice(-80))})`)
        t.expect(!(await markdownOf(host)).includes('hello.md'), 'nor are they in the owner’s')
        t.eq([await fileOf(host, 'hello.md'), await fileOf(host, 'test.py')], [null, null], 'no file written')
        t.eq((await windowsOf(host)).windows.length, 0, 'no window left on the owner')
        await t.shots('rejected')
    },
})

// Item 1, neighbour: the first file by the slash command ("/code"), not
// typed backticks; the rest as reported.
scenarios.push({
    name: 'accept-fc-1n-slash-command',
    tags: ['live', 'suggest', 'files', 'files-collab', 'acceptance'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'comment')
        await liveOn(t, peer)
        await paragraphUnderList(t, peer)
        t.step('the guest: /code, hello.md, then "+" test.py')
        await slash(peer, 'code')
        await nameAndType(t, peer, 'hello.md', '# Hello', { brisk: true })
        await plusTab(t, peer, 'test.py', 'print(1)', { brisk: true })
        await t.settled([host, peer])
        await t.within(host, async () => JSON.stringify((await shownOf(host)).map((w) => w.tabs)) === JSON.stringify([['hello.md', 'test.py']]), 8000, `the owner: one window, hello.md | test.py (${JSON.stringify(await shownOf(host))})`)
        await caretAgrees(t, peer, host, 'end of test.py', { path: 'test.py', line: 1, column: 8 })
        await t.shots('suggested')
        await acceptAll(t, host, [peer])
        await t.within(host, async () => (await fileOf(host, 'hello.md')) === '# Hello' && (await fileOf(host, 'test.py')) === 'print(1)', 8000, 'both files written')
        await everyTabNames(t, host, 'owner', ['hello.md', 'test.py'])
        await everyTabNames(t, peer, 'guest', ['hello.md', 'test.py'])
    },
})

// 2. As reported: the commenter removes a fence named by a file (its code
// emptied, Backspace in the empty code: how a block is taken away); the
// owner must get ✓ and × for it.
const removalSeen = async (t, host) => {
    await t.within(host, async () => (await pillsOf(host)).length === 1, 6000, `the owner’s ✓/× for the removal (${JSON.stringify(await pillsOf(host))})`)
    t.expect(await host.evaluate(() => !!document.querySelector('.ezco-mde-body .cm-editor[data-fence] .cm-suggestion-line-del')), 'the fence’s code drawn struck')
}
scenarios.push({
    name: 'accept-fc-2-remove-fence',
    tags: ['live', 'suggest', 'files', 'files-collab', 'acceptance'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'comment')
        await liveOn(t, peer)
        const name = `remove-${fresh()}.md`
        await hostFence(t, host, peer, name, 'two words')
        await t.within(peer, async () => (await markdownOf(peer)).includes(`\`\`\`${name}\ntwo words\n\`\`\``), 6000, 'the commenter has the fence')
        t.step('the commenter empties the code and presses Backspace in it')
        await peer.locator('.ezco-mde-body .cm-editor[data-fence] .cm-line').first().click()
        await t.within(peer, inCode, 3000, 'the caret in the code')
        await peer.keyboard.press('Control+KeyA')
        await peer.keyboard.press('Backspace')
        await frames(peer)
        await peer.keyboard.press('Backspace')
        await drawn(peer)
        await t.settled([host, peer])
        const md = await markdownOf(peer)
        t.log(`commenter's note after: ${JSON.stringify(md.slice(-100))}`)
        if (md.includes(name)) {
            t.log('Backspace in the empty code left the fence: emptied field, Backspace instead')
            await peer.locator('.ezco-mde-body .cm-editor[data-fence] .cm-toolbar-input').last().click()
            await peer.keyboard.press('Control+KeyA')
            await peer.keyboard.press('Backspace')
            await frames(peer)
            await peer.keyboard.press('Backspace')
            await drawn(peer)
            await t.settled([host, peer])
        }
        await t.shots('removed')
        await removalSeen(t, host)
        t.expect((await pillsOf(peer)).length === 0, 'the commenter sees no ✓/× of its own')
        await t.shots('owner sees ✓ and ×')
        await pressAgain(t, host, 'accept')
        await t.settled([host, peer])
        await t.within(host, async () => !(await markdownOf(host)).includes(name), 6000, 'the fence gone from the owner’s note')
        await t.within(peer, async () => !(await markdownOf(peer)).includes(name), 6000, 'and from the commenter’s')
        t.eq(await fileOf(host, name), 'two words', 'the file itself is left (the reference went, not the file)')
        await t.shots('accepted')
    },
})

// Item 2, neighbour: one tab of a two-file group removed by its ×.
scenarios.push({
    name: 'accept-fc-2n-tab-close',
    tags: ['live', 'suggest', 'files', 'files-collab', 'acceptance'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'comment')
        await liveOn(t, peer)
        const one = `keep-${fresh()}.md`
        const two = `drop-${fresh()}.py`
        await hostGroup(t, host, peer, one, 'kept', two, 'x = 1')
        await t.within(peer, async () => (await markdownOf(peer)).includes(two), 6000, 'the commenter has both')
        t.step(`the commenter presses the × on ${two}’s tab`)
        const win = peer.locator('.ezco-mde-body .cm-editor[data-fence]:not([data-tab-hidden="true"])')
        const tabs = win.locator('.cm-toolbar-tab')
        t.log(`commenter tabs: ${JSON.stringify(await tabs.evaluateAll((els) => els.map((e) => e.textContent)))}`)
        const close = tabs.filter({ hasText: two }).locator('[class*="close"], button').first()
        if (await close.count()) await close.click()
        else {
            // The shown tab is the field: its × beside the field.
            await win.locator('.cm-toolbar-tab-close, [class*="tab-close"]').last().click()
        }
        await drawn(peer)
        await t.settled([host, peer])
        t.log(`commenter's note: ${JSON.stringify((await markdownOf(peer)).slice(-140))}`)
        t.expect(!(await markdownOf(peer)).includes(two) && (await markdownOf(peer)).includes(one), `the commenter's note lost ${two} only`)
        await t.shots('tab closed')
        await removalSeen(t, host)
        // Only the removed fence reads as struck: the kept file's tab not.
        const struck = await host.evaluate(() => Object.fromEntries([...document.querySelectorAll('.ezco-mde-body .cm-editor[data-fence]:not([data-tab-hidden="true"]) .cm-toolbar-tab-label, .ezco-mde-body .cm-editor[data-fence]:not([data-tab-hidden="true"]) .cm-toolbar-input')].map((el) => {
            let through = false
            for (let e = el; e && !e.matches('.ezco-mde-body'); e = e.parentElement) through ||= getComputedStyle(e).textDecorationLine.includes('line-through')
            return [el.textContent || el.value, through]
        })))
        t.log(`owner's tabs struck: ${JSON.stringify(struck)}`)
        t.eq(struck[one], false, `the kept ${one}’s tab is not drawn struck`)
        t.eq(struck[two], true, `the removed ${two}’s tab is drawn struck`)
        await pressAgain(t, host, 'accept')
        await t.settled([host, peer])
        await t.within(host, async () => !(await markdownOf(host)).includes(two) && (await markdownOf(host)).includes(`\`\`\`${one}\nkept\n\`\`\``), 6000, `the owner’s note keeps ${one} only`)
        await t.shots('accepted')
    },
})

// Item 2, neighbour: the owner rejects the removal; the fence stays on
// both sides, its file untouched.
scenarios.push({
    name: 'accept-fc-2n-reject-removal',
    tags: ['live', 'suggest', 'files', 'files-collab', 'acceptance'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'comment')
        await liveOn(t, peer)
        const name = `stays-${fresh()}.md`
        await hostFence(t, host, peer, name, 'still here')
        await t.within(peer, async () => (await markdownOf(peer)).includes(name), 6000, 'the commenter has the fence')
        const field = peer.locator('.ezco-mde-body .cm-editor[data-fence] .cm-toolbar-input').last()
        await field.click()
        await t.within(peer, inField, 3000, 'the field focused')
        await peer.keyboard.press('Control+KeyA')
        await peer.keyboard.press('Backspace')
        await frames(peer)
        await peer.keyboard.press('Backspace')
        await drawn(peer)
        await t.settled([host, peer])
        await removalSeen(t, host)
        t.step('the owner rejects')
        await pressAgain(t, host, 'reject')
        await t.settled([host, peer])
        await t.within(peer, async () => (await markdownOf(peer)).includes(`\`\`\`${name}\nstill here\n\`\`\``), 6000, `the fence back in the commenter’s note (${JSON.stringify((await markdownOf(peer)).slice(-80))})`)
        t.expect((await markdownOf(host)).includes(`\`\`\`${name}\nstill here\n\`\`\``), 'the owner’s note keeps it')
        t.eq(await fileOf(host, name), 'still here', 'the file untouched')
        await t.within(peer, async () => (await shownOf(peer)).some((w) => w.field === name && w.code.startsWith('still here')), 6000, `the commenter’s window named and filled again (${JSON.stringify(await shownOf(peer))})`)
        await t.shots('rejected')
    },
})

// 3. As reported: the owner, live with an editor, types a new file's
// fence; it is created, nothing asked.
async function ownerNewFile(t, rights, how) {
    const { host, peer } = await sharedPair(t, rights)
    await liveOn(t, peer)
    const name = `own-${fresh()}.md`
    await paragraphUnderList(t, host)
    if (how === 'plus') {
        const first = `first-${fresh()}.md`
        await typeFence(t, host, first, 'first', { brisk: true })
        t.step(`the owner adds "+" ${name}`)
        await plusTab(t, host, name, 'mine, live', { brisk: true })
    } else if (how === 'slash') {
        t.step(`the owner: /code, ${name}`)
        await slash(host, 'code')
        await nameAndType(t, host, name, 'mine, live', { brisk: true })
    } else {
        t.step(`the owner types \`\`\`${name}`)
        await typeFence(t, host, name, 'mine, live', { brisk: true })
    }
    await t.settled([host, peer])
    await t.shots('typed')
    const asked = await host.evaluate(() => [...document.querySelectorAll('.ezco-mde-file-proposal, .ezco-mde-body .ezco-mde-suggestion-controls')].filter((e) => e.getBoundingClientRect().height > 0).map((e) => e.textContent))
    t.eq(asked, [], 'nothing asks the owner to confirm')
    await t.within(host, async () => (await fileOf(host, name)) === 'mine, live', 8000, `${name} created (${JSON.stringify(await fileOf(host, name))})`)
    await t.within(peer, async () => (await markdownOf(peer)).includes(`\`\`\`${name}\nmine, live\n\`\`\``), 6000, 'the peer has the fence')
    t.eq(await peer.evaluate(() => [...document.querySelectorAll('.ezco-mde-file-proposal')].filter((e) => e.getBoundingClientRect().height > 0).length), 0, 'the peer is not asked either')
    t.eq(await fileOf(peer, name), null, 'nothing written in the peer’s vault')
}
scenarios.push({ name: 'accept-fc-3-owner-new-file', tags: ['live', 'files', 'files-collab', 'acceptance'], run: (t) => ownerNewFile(t, 'edit', 'typed') })
scenarios.push({ name: 'accept-fc-3n-with-commenter', tags: ['live', 'files', 'files-collab', 'acceptance'], run: (t) => ownerNewFile(t, 'comment', 'typed') })
scenarios.push({ name: 'accept-fc-3n-plus-tab', tags: ['live', 'files', 'files-collab', 'acceptance'], run: (t) => ownerNewFile(t, 'edit', 'plus') })
scenarios.push({ name: 'accept-fc-3n-slash', tags: ['live', 'files', 'files-collab', 'acceptance'], run: (t) => ownerNewFile(t, 'edit', 'slash') })

// 4. As reported: the editor's caret and selection inside the owner's
// fence, drawn on the owner; and the owner's on the editor.
async function selectionAgrees(t, mover, other, label, path, text) {
    await t.settled([mover, other])
    const self = (await liveOf(mover))?.self
    t.log(`${label}: mover self ${JSON.stringify(self)}`)
    const seen = await t.within(other, async () => (await liveOf(other))?.drawnCarets?.find((c) => c.fence?.path === path && c.rect && c.selection), 6000, `${label}: the other draws the caret and a selection in ${path} (${JSON.stringify((await liveOf(other))?.drawnCarets)})`)
    if (seen && self?.fence) t.eq([seen.fence.anchorLine, seen.fence.anchorColumn, seen.fence.line, seen.fence.column], [self.fence.anchorLine, self.fence.anchorColumn, self.fence.line, self.fence.column], `${label}: the same range on both`)
    const drawnText = () => other.evaluate(() => [...document.querySelectorAll('.ezco-mde-body .cm-editor[data-fence]:not([data-tab-hidden="true"]) .cm-peer-selection')].map((e) => e.textContent).join(''))
    await t.within(other, async () => (await drawnText()) === text, 3000, `${label}: the selection drawn over “${text}” (${JSON.stringify(await drawnText())})`)
    return seen
}
scenarios.push({
    name: 'accept-fc-4-caret-selection',
    tags: ['live', 'presence', 'files-collab', 'acceptance'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        await liveOn(t, peer)
        const name = `sel-${fresh()}.py`
        await hostFence(t, host, peer, name, 'alpha = 1\nbeta = alpha + 2')
        await t.within(peer, async () => (await markdownOf(peer)).includes(name), 6000, 'the peer has the fence')
        t.step('the peer clicks into line 2, End, selects the last word back (Ctrl+Shift+←)')
        await peer.locator('.ezco-mde-body .cm-editor[data-fence] .cm-line').nth(1).click()
        await t.within(peer, inCode, 3000, 'the peer’s caret in the code')
        await peer.keyboard.press('End')
        await caretAgrees(t, peer, host, 'peer caret', { path: name, line: 2, column: 16 })
        // "beta = alpha + 2": four to the left stands after "alpha".
        for (let i = 0; i < 4; i++) await peer.keyboard.press('ArrowLeft')
        await peer.keyboard.press('Control+Shift+ArrowLeft')
        await frames(peer)
        await selectionAgrees(t, peer, host, 'peer selection', name, 'alpha')
        await t.shots('peer selects')
        t.step('the owner clicks into line 1 and selects “alpha” (Shift+Ctrl+→ from its start)')
        await host.locator('.ezco-mde-body .cm-editor[data-fence] .cm-line').first().click()
        await t.within(host, inCode, 3000, 'the owner’s caret in the code')
        await host.keyboard.press('Home')
        await host.keyboard.press('Control+Shift+ArrowRight')
        await frames(host)
        await selectionAgrees(t, host, peer, 'owner selection', name, 'alpha')
        await t.shots('owner selects')
    },
})

// Item 4, neighbour: a selection across two lines of the fence.
scenarios.push({
    name: 'accept-fc-4n-two-line-selection',
    tags: ['live', 'presence', 'files-collab', 'acceptance'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        await liveOn(t, peer)
        const name = `two-${fresh()}.py`
        await hostFence(t, host, peer, name, 'one = 1\ntwo = 2\nthree = 3')
        await t.within(peer, async () => (await markdownOf(peer)).includes(name), 6000, 'the peer has the fence')
        await peer.locator('.ezco-mde-body .cm-editor[data-fence] .cm-line').first().click()
        await t.within(peer, inCode, 3000, 'the peer’s caret in the code')
        await peer.keyboard.press('Home')
        await peer.keyboard.press('ArrowRight')
        await peer.keyboard.press('ArrowRight')
        await peer.keyboard.press('Shift+ArrowDown')
        await frames(peer)
        await selectionAgrees(t, peer, host, 'two lines', name, 'e = 1tw')
        await t.shots('two lines selected')
    },
})

// Item 4, neighbour: a fence in a list item (same window, nested).
scenarios.push({
    name: 'accept-fc-4n-fence-in-list',
    tags: ['live', 'presence', 'files-collab', 'acceptance'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        await liveOn(t, peer)
        const name = `nested-${fresh()}.js`
        t.step('the owner: a new list item, a fence in it')
        await typeAt(host, items(host).last().locator('p'), '')
        await host.keyboard.press('Enter')
        await drawn(host)
        await typeFence(t, host, name, 'let nested = true')
        await t.settled([host, peer])
        t.log(`owner's note: ${JSON.stringify((await markdownOf(host)).slice(-120))}`)
        await t.within(peer, async () => (await markdownOf(peer)).includes(name), 6000, 'the peer has the fence')
        await caretAgrees(t, host, peer, 'owner at the end', { path: name, line: 1, column: 17 })
        await peer.locator('.ezco-mde-body li .cm-editor[data-fence] .cm-line').first().click()
        await t.within(peer, inCode, 3000, 'the peer’s caret in the nested code')
        await peer.keyboard.press('Home')
        for (let i = 0; i < 3; i++) await peer.keyboard.press('ArrowRight')
        await frames(peer)
        await caretAgrees(t, peer, host, 'peer at 3', { path: name, line: 1, column: 3 })
        await peer.keyboard.press('Shift+End')
        await frames(peer)
        await selectionAgrees(t, peer, host, 'nested selection', name, ' nested = true')
        await t.shots('nested')
    },
})

// Item 4, neighbour: the peer's caret in a tab the owner does not show:
// not drawn in the tab shown; drawn once the owner shows that tab.
scenarios.push({
    name: 'accept-fc-4n-hidden-tab',
    tags: ['live', 'presence', 'files-collab', 'acceptance'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'edit')
        await liveOn(t, peer)
        const one = `front-${fresh()}.md`
        const two = `back-${fresh()}.py`
        await hostGroup(t, host, peer, one, 'front text', two, 'back = 0')
        await t.within(peer, async () => (await markdownOf(peer)).includes(two), 6000, 'the peer has both')
        t.step(`the peer shows ${one} and clicks into it; the owner still shows ${two}`)
        const peerTab = peer.locator('.ezco-mde-body .cm-editor[data-fence]:not([data-tab-hidden="true"]) .cm-toolbar-tab-label', { hasText: one }).filter({ visible: true })
        if (await peerTab.count()) await peerTab.first().click()
        await frames(peer)
        await peer.locator('.ezco-mde-body .cm-editor[data-fence]:not([data-tab-hidden="true"]) .cm-line').first().click()
        await t.within(peer, inCode, 3000, 'the peer’s caret in the code')
        await peer.keyboard.press('End')
        await frames(peer)
        await t.settled([host, peer])
        // Owner's caret is also in this fence's group (it typed it): click
        // out into the list so only the peer's caret concerns us.
        await typeAt(host, items(host).first().locator('p'), '')
        await t.settled([host, peer])
        t.log(`owner shows ${JSON.stringify(await shownOf(host))}; draws ${JSON.stringify((await liveOf(host))?.drawnCarets)}`)
        const strayInShown = await host.evaluate(() => {
            const win = [...document.querySelectorAll('.ezco-mde-body .cm-editor[data-fence]')].find((w) => w.getAttribute('data-tab-hidden') !== 'true')
            return [...(win?.querySelectorAll('[class*="peer"]') ?? [])].filter((e) => e.getBoundingClientRect().width > 0 || e.getBoundingClientRect().height > 0).length
        })
        t.eq(strayInShown, 0, `no caret of the peer drawn in ${two}, the tab shown`)
        await t.shots('peer in the hidden tab')
        t.step(`the owner shows ${one}`)
        await host.locator('.ezco-mde-body .cm-editor[data-fence]:not([data-tab-hidden="true"]) .cm-toolbar-tab-label', { hasText: one }).filter({ visible: true }).first().click()
        await frames(host)
        await caretAgrees(t, peer, host, 'shown at last', { path: one, line: 1, column: 10 })
        await t.shots('owner shows it')
    },
})

// 5. As reported: the commenter edits inside a fence named by a file
// (mid-line, then a new line); the owner sees it, accepts, the file holds it.
scenarios.push({
    name: 'accept-fc-5-suggest-in-fence',
    tags: ['live', 'suggest', 'files', 'files-collab', 'acceptance'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'comment')
        await liveOn(t, peer)
        const name = `opened-${fresh()}.md`
        await hostFence(t, host, peer, name, 'red blue')
        await t.within(peer, async () => (await markdownOf(peer)).includes(`\`\`\`${name}\nred blue\n\`\`\``), 6000, 'the commenter has the fence')
        t.step('the commenter types “ green” after “red”, then a new line “yellow”')
        await peer.locator('.ezco-mde-body .cm-editor[data-fence] .cm-line').first().click()
        await t.within(peer, inCode, 3000, 'the caret in the code')
        await peer.keyboard.press('Home')
        for (let i = 0; i < 3; i++) await peer.keyboard.press('ArrowRight')
        await typeKeys(peer, ' green')
        await peer.keyboard.press('End')
        await peer.keyboard.press('Enter')
        await typeKeys(peer, 'yellow')
        await idle(peer)
        await t.settled([host, peer])
        await t.shots('typed')
        t.step('the owner sees it in the fence, with ✓ and ×')
        await t.within(host, async () => (await pillsOf(host)).length >= 1, 6000, 'the owner’s ✓/×')
        const ins = await host.evaluate(() => [...document.querySelectorAll('.ezco-mde-body .cm-editor[data-fence] .cm-suggestion-ins')].map((e) => { const c = e.cloneNode(true); c.querySelectorAll('.cm-peer-caret').forEach((x) => x.remove()); return c.textContent }))
        t.log(`owner draws inserted: ${JSON.stringify(ins)}; code ${JSON.stringify(await shownOf(host))}`)
        t.expect(ins.join('').includes('green') && ins.join('').includes('yellow'), 'both insertions drawn in the owner’s fence')
        t.eq(await host.evaluate(() => [...document.querySelectorAll('.ezco-mde-body .cm-editor[data-fence]:not([data-tab-hidden="true"]) .cm-line')].length), 2, 'the owner sees “yellow” on a line of its own (two lines)')
        // The cursor API inside a fence holding a pending suggestion: the
        // commenter's caret (after "yellow", line 2) where the owner draws it.
        await caretAgrees(t, peer, host, 'after the suggested line', { path: name, line: 2, column: 6 })
        await t.shots('owner sees it')
        await acceptAll(t, host, [peer])
        await t.within(host, async () => (await fileOf(host, name)) === 'red green blue\nyellow', 8000, `the file holds the edit (${JSON.stringify(await fileOf(host, name))})`)
        t.expect((await markdownOf(peer)).includes(`\`\`\`${name}\nred green blue\nyellow\n\`\`\``), 'the commenter’s note holds it')
        await t.shots('accepted')
    },
})

// Item 5, neighbour: a deletion inside the fence (Backspace), drawn struck.
scenarios.push({
    name: 'accept-fc-5n-delete-in-fence',
    tags: ['live', 'suggest', 'files', 'files-collab', 'acceptance'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'comment')
        await liveOn(t, peer)
        const name = `cut-${fresh()}.md`
        await hostFence(t, host, peer, name, 'keep cut')
        await t.within(peer, async () => (await markdownOf(peer)).includes(name), 6000, 'the commenter has the fence')
        await peer.locator('.ezco-mde-body .cm-editor[data-fence] .cm-line').first().click()
        await t.within(peer, inCode, 3000, 'the caret in the code')
        await peer.keyboard.press('End')
        for (let i = 0; i < 4; i++) await peer.keyboard.press('Backspace')
        await idle(peer)
        await t.settled([host, peer])
        await t.within(host, async () => (await pillsOf(host)).length >= 1, 6000, 'the owner’s ✓/×')
        const del = await host.evaluate(() => [...document.querySelectorAll('.ezco-mde-body .cm-editor[data-fence] [class*="suggestion-del"]')].map((e) => e.textContent).join(''))
        t.eq(del, ' cut', 'the owner draws “ cut” struck')
        await t.shots('owner sees the deletion')
        await acceptAll(t, host, [peer])
        await t.within(host, async () => (await fileOf(host, name)) === 'keep', 8000, `the file holds the deletion (${JSON.stringify(await fileOf(host, name))})`)
    },
})

// Item 5, neighbour: the owner rejects; the commenter's text leaves.
scenarios.push({
    name: 'accept-fc-5n-reject',
    tags: ['live', 'suggest', 'files', 'files-collab', 'acceptance'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'comment')
        await liveOn(t, peer)
        const name = `nope-${fresh()}.md`
        await hostFence(t, host, peer, name, 'as is')
        await t.within(peer, async () => (await markdownOf(peer)).includes(name), 6000, 'the commenter has the fence')
        await peer.locator('.ezco-mde-body .cm-editor[data-fence] .cm-line').first().click()
        await t.within(peer, inCode, 3000, 'the caret in the code')
        await peer.keyboard.press('End')
        await typeKeys(peer, ' plus')
        await idle(peer)
        await t.settled([host, peer])
        await t.within(host, async () => (await pillsOf(host)).length >= 1, 6000, 'the owner’s ✓/×')
        // The caret after the suggested " plus" (column 10), drawn where
        // the commenter has it: after "plus", not after "as is".
        await caretAgrees(t, peer, host, 'after the suggested words', { path: name, line: 1, column: 10 })
        await t.shots('caret after the suggestion')
        await pressAgain(t, host, 'reject')
        await t.settled([host, peer])
        await t.within(peer, async () => (await markdownOf(peer)).includes(`\`\`\`${name}\nas is\n\`\`\``), 6000, `the commenter’s text leaves (${JSON.stringify((await markdownOf(peer)).slice(-60))})`)
        await t.within(peer, async () => (await shownOf(peer)).some((w) => w.code.startsWith('as is') && !w.code.includes('plus')), 6000, `the commenter’s window shows “as is” (${JSON.stringify(await shownOf(peer))})`)
        t.eq(await fileOf(host, name), 'as is', 'the file unchanged')
        await t.shots('rejected')
    },
})

// Item 5, neighbour: the edit in the second tab of a group.
scenarios.push({
    name: 'accept-fc-5n-second-tab',
    tags: ['live', 'suggest', 'files', 'files-collab', 'acceptance'],
    async run(t) {
        const { host, peer } = await sharedPair(t, 'comment')
        await liveOn(t, peer)
        const one = `a-${fresh()}.md`
        const two = `b-${fresh()}.py`
        await hostGroup(t, host, peer, one, 'first file', two, 'n = 1')
        await t.within(peer, async () => (await markdownOf(peer)).includes(two), 6000, 'the commenter has both')
        const peerTab = peer.locator('.ezco-mde-body .cm-editor[data-fence]:not([data-tab-hidden="true"]) .cm-toolbar-tab-label', { hasText: two }).filter({ visible: true })
        if (await peerTab.count()) await peerTab.first().click()
        await frames(peer)
        await peer.locator('.ezco-mde-body .cm-editor[data-fence]:not([data-tab-hidden="true"]) .cm-line').first().click()
        await t.within(peer, inCode, 3000, 'the caret in the code')
        await peer.keyboard.press('End')
        await typeKeys(peer, '0')
        await idle(peer)
        await t.settled([host, peer])
        t.log(`owner shows ${JSON.stringify(await shownOf(host))}`)
        const hostTab = host.locator('.ezco-mde-body .cm-editor[data-fence]:not([data-tab-hidden="true"]) .cm-toolbar-tab-label', { hasText: two }).filter({ visible: true })
        if (await hostTab.count()) await hostTab.first().click()
        await frames(host)
        await t.within(host, async () => (await pillsOf(host)).length >= 1, 6000, `the owner’s ✓/× in ${two}`)
        await t.within(host, () => host.evaluate(() => [...document.querySelectorAll('.ezco-mde-body .cm-editor[data-fence]:not([data-tab-hidden="true"]) .cm-suggestion-ins')].map((e) => { const c = e.cloneNode(true); c.querySelectorAll('.cm-peer-caret').forEach((x) => x.remove()); return c.textContent }).join('') === '0'), 6000, 'the “0” drawn in the owner’s second tab')
        await t.shots('owner sees it')
        await acceptAll(t, host, [peer])
        await t.within(host, async () => (await fileOf(host, two)) === 'n = 10', 8000, `${two} holds the edit (${JSON.stringify(await fileOf(host, two))})`)
        t.eq(await fileOf(host, one), 'first file', `${one} untouched`)
    },
})

/** Until the `[[` note menu (wikilink.ts: `.ezco-mde-wikilink-menu`, not
 *  lib.mjs `menuShown`'s slash menu) stands on `page`. */
const noteMenuShown = (page, ms = 5000) => waitFor(page, () => page.evaluate(() => [...document.querySelectorAll('.ezco-mde-wikilink-menu')].some((m) => m.getBoundingClientRect().height > 0)), ms, 'the note menu').then(() => true, () => false)

// Item 2's untried neighbour (fix round 2): an embed line as the file
// reference. First, whether `![[` opens the note menu in a shared live
// note at all, on both sides (the acceptance pass could not tell the
// harness from the editor).
scenarios.push({
    name: 'fc-embed-menu-in-shared-note',
    tags: ['live', 'files', 'files-collab'],
    async run(t) {
        // Not shared first: the editor's own behaviour to compare with.
        const alone = await t.host()
        t.step('the owner, not sharing, types ![[ under the list')
        await paragraphUnderList(t, alone)
        await typeKeys(alone, '![[')
        const before = await noteMenuShown(alone)
        t.log(`not shared: the menu ${before ? 'opens' : 'does not open'}; [[ alone: see below`)
        await alone.keyboard.press('Escape')
        await typeKeys(alone, ' [[')
        t.log(`not shared, [[ alone: the menu ${(await noteMenuShown(alone)) ? 'opens' : 'does not open'}`)
        await alone.keyboard.press('Escape')
        await alone.keyboard.press('Home')
        await alone.keyboard.press('Shift+End')
        await alone.keyboard.press('Backspace')
        const { host, peer } = await sharedPair(t, 'edit')
        await liveOn(t, peer)
        // Shared, on both sides: `![[` does as it does alone (it opens no
        // menu: the editor's own behaviour, wikilink.ts's trigger is `[[`
        // after a space or a line's start), and `[[` opens the note menu.
        for (const [who, page] of [['owner', host], ['peer', peer]]) {
            t.step(`${who} types ![[ under the list, then [[`)
            await paragraphUnderList(t, page)
            await typeKeys(page, '![[')
            const embed = await noteMenuShown(page, 3000)
            t.log(`${who}: ![[ ${embed ? 'opens' : 'does not open'} the note menu`)
            t.eq(embed, before, `${who}: ![[ does in a shared note what it does alone`)
            await page.keyboard.press('Escape')
            await typeKeys(page, ' [[')
            t.expect(await noteMenuShown(page), `${who}: [[ opens the note menu in a shared live note`)
            await page.keyboard.press('Escape')
            await t.settled([host, peer])
        }
    },
})
