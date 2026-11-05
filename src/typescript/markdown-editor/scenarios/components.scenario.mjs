// SPDX-License-Identifier: AGPL-3.0-only
// ==============================================================================
// Every component on both sides: the maintainer's two cases, and a sample
// ==============================================================================
//
// "I added two items, 4 and 5, with text in each, which rendered to the
// document owner as a single flat sentence outside the list. I then (from
// the peer side) created and suggested a file, whose text also just
// rendered inline." Each case here is typed in the peer's browser and
// looked at in the host's, a shot of both sides per step: as a suggestion
// (Can comment), accepted with ✓ or rejected with ×, and as a live edit
// (Can edit). The whole table, typed in both engines, is
// `src/lib/editor/live/components.test.ts`; this is the demo, as a person
// sees it. docs/agent-2026-10-26/m3-live-components.md has the record.

import { typeKeys, frames, idle, markdownOf, menuShown, sentence, sharedPair, statusOf, textOf, typeAt, waitFor } from './lib.mjs'

/** The sharing note's list items, in the body. */
const items = (page) => page.locator('.ezco-mde-body ol > li')

/** Joined and live, the live document in: typing before it arrives is
 *  dropped (SESSION.md). */
async function live(t, peer) {
    await t.within(peer, async () => /\blive\b/.test((await statusOf(peer)) ?? ''), 20_000, 'the peer’s status to say live')
    await t.within(peer, () => peer.evaluate(() => window.editor?.storage.liveSession?.session?.ready === true), 20_000, 'the peer’s live document')
}

/** What the host draws in its list: [is it a suggestion, its text]. */
const listOf = (page) => page.evaluate(() => [...document.querySelectorAll('.ezco-mde-body ol > li')].map((li) => {
    // Without the others' carets (a name tag is text in the item).
    const copy = li.cloneNode(true)
    copy.querySelectorAll('.ezco-mde-presence').forEach((caret) => caret.remove())
    return [li.classList.contains('ezco-mde-suggestion-ins'), copy.textContent.replace(/\s+/g, ' ').trim()]
}))

/** The fence cards a suggestion draws: name, tag, code. */
const cardsOf = (page) => page.evaluate(() => [...document.querySelectorAll('.ezco-mde-body .ezco-mde-suggestion-fence')].map((c) => ({
    file: c.dataset.file ?? null,
    // A suggested fence is a code window (suggested-code.ts): its name is
    // its field's, its code CodeMirror's lines.
    name: c.querySelector('.cm-toolbar-input')?.value,
    tag: c.querySelector('.ezco-mde-suggestion-fence-tag')?.textContent ?? null,
    // The code's own text: not what widgets draw in its lines (the
    // controls, the tag, a peer's caret name).
    code: [...c.querySelectorAll('.cm-line')].map((l) => {
        const copy = l.cloneNode(true)
        copy.querySelectorAll('.cm-peer-caret, .cm-suggestion-controls, .cm-suggestion-ins, .cm-widgetBuffer').forEach((w) => w.remove())
        return copy.textContent
    }).join('\n'),
})))

/** A file of the page's vault (reading is fine; nothing acts through it). */
const fileOf = (page, path) => page.evaluate((p) => window.editor.storage.persistence.options.fs.readFile(p).catch(() => null), path)

const controls = (page) => page.locator('.ezco-mde-body .ezco-mde-suggestion-controls')

/** The peer, at the end of item 3: Enter, an item, Enter, another. */
async function addItems(t, peer, four, five) {
    await caretAtEnd(t, peer, items(peer).nth(2).locator('p'))
    await peer.keyboard.press('Enter')
    await typeKeys(peer, four)
    await peer.keyboard.press('Enter')
    await typeKeys(peer, five)
}

/** The peer, under the list: `/code`, a name in the field, the code. */
async function addFence(t, peer, name, code) {
    await caretAtEnd(t, peer, items(peer).last().locator('p'))
    await peer.keyboard.press('Enter')
    await peer.keyboard.press('Enter')
    await typeKeys(peer, '/code')
    await menuShown(peer, 'code')
    await peer.keyboard.press('Enter')
    await t.within(peer, () => peer.evaluate(() => document.activeElement?.classList.contains('cm-toolbar-input')), 5000, 'the fence’s field to take the focus')
    await typeKeys(peer, name)
    // As a person does: Enter once the dropdown offers to make it.
    await t.within(peer, () => peer.evaluate((n) => [...document.querySelectorAll('.cm-search-result-label')].some((row) => row.textContent.includes(`"${n}"`)), name), 10_000, 'the dropdown to offer the name')
    await peer.keyboard.press('Enter')
    // The name taken, the caret goes into the code by itself (the name
    // is written into the note first); ↓ only if it does not, as a person
    // would.
    const inCode = () => peer.evaluate(() => !!document.activeElement?.classList.contains('cm-content'))
    if (!(await waitFor(peer, inCode, 3000, 'the caret in the code').catch(() => false))) await peer.keyboard.press('ArrowDown')
    await t.within(peer, inCode, 5000, 'the caret in the code')
    await idle(peer)
    await frames(peer)
    await typeKeys(peer, code)
}

/**
 * The caret at the end of `locator`'s text by a click (and End), checked:
 * after the join, the peer's first click in the note does not place the
 * caret (SESSION.md), and a person clicks again. Logged when it took two.
 */
async function caretAtEnd(t, page, locator) {
    for (let attempt = 1; attempt <= 3; attempt++) {
        await typeAt(page, locator, '')
        // In that block (its text the element's own), at its end.
        const own = await locator.evaluate((el) => {
            const copy = el.cloneNode(true)
            copy.querySelectorAll('[contenteditable="false"]').forEach((w) => w.remove())
            return copy.textContent.trim()
        })
        const atEnd = await page.evaluate((text) => {
            const { $head } = window.editor.state.selection
            return $head.parent.isTextblock && $head.parentOffset === $head.parent.content.size && $head.parent.textContent.trim() === text
        }, own)
        if (atEnd) return
        t.log(`click ${attempt} at the end of the text did not place the caret there (${await page.evaluate(() => `caret in “${window.editor.state.selection.$head.parent.textContent.slice(-20)}”, focus on ${document.activeElement?.tagName}.${document.activeElement?.className}`)})`)
    }
    t.expect(false, 'the caret at the end of the text')
}

const fresh = () => Math.random().toString(36).slice(2, 7)

export const scenarios = [
    {
        name: 'components-list-suggested',
        tags: ['live', 'suggest', 'components'],
        async run(t) {
            const { host, peer } = await sharedPair(t, 'comment')
            await live(t, peer)
            t.step('the peer adds items 4 and 5 (Can comment)')
            const [four, five] = [`Fourth ${fresh()}.`, `Fifth ${fresh()}.`]
            await addItems(t, peer, four, five)
            await t.shots('items typed')
            t.step('the host sees two suggested items in the list, ✓ and × beside the last')
            await t.within(host, async () => {
                const list = await listOf(host)
                return list.length === 5 && list[3][0] && list[4][0] && list[3][1].startsWith(four) && list[4][1].startsWith(five)
            }, 8000, 'items 4 and 5 drawn as suggested list items')
            t.log(`host's list: ${JSON.stringify(await listOf(host))}`)
            t.expect(!(await host.evaluate(() => [...document.querySelectorAll('.ezco-mde-body > p, .ezco-mde-body span.ezco-mde-suggestion-ins')].some((el) => el.textContent.includes('Fourth')))), 'no flat sentence outside the list')
            t.eq(await controls(host).count(), 1, 'one pair of controls')
            t.expect(await controls(host).first().evaluate((el) => !!el.closest('li')?.textContent.includes('Fifth')), 'the controls beside item 5')
            await t.shots('items suggested')
            t.step('the host presses ✓')
            await controls(host).first().locator('.is-accept').click()
            await t.within(host, async () => (await markdownOf(host)).includes(`4. ${four}\n5. ${five}`), 6000, 'the host’s note to hold 4. and 5.')
            await t.within(peer, async () => (await markdownOf(peer)).includes(`4. ${four}\n5. ${five}`), 6000, 'the peer’s note to hold 4. and 5.')
            await t.within(host, async () => (await controls(host).count()) === 0, 4000, 'no controls left')
            t.expect((await listOf(host)).every(([ins]) => !ins), 'the items are the note’s now')
            await t.shots('accepted')
        },
    },
    {
        name: 'components-file-suggested',
        tags: ['live', 'suggest', 'components', 'files'],
        async run(t) {
            const { host, peer } = await sharedPair(t, 'comment')
            await live(t, peer)
            const name = `ideas/plan-${fresh()}.ts`
            t.step(`the peer makes a fence named ${name} (Can comment)`)
            await addFence(t, peer, name, 'export const plan = 1')
            await t.within(peer, async () => (await markdownOf(peer)).includes(`\`\`\`${name}\nexport const plan = 1\n\`\`\``), 6000, 'the peer’s note to name the fence by its file')
            await t.shots('fence typed')
            t.step('the host sees a proposed file')
            await t.within(host, async () => (await cardsOf(host)).some((c) => c.file === name && c.tag === 'new file' && c.code === 'export const plan = 1'), 8000, 'a card: the name, “new file”, the code')
            t.log(`cards: ${JSON.stringify(await cardsOf(host))}`)
            t.expect(!(await host.evaluate(() => [...document.querySelectorAll('.ezco-mde-body span.ezco-mde-suggestion-ins')].some((el) => el.textContent.includes('export const')))), 'not inline text')
            t.eq(await fileOf(host, name), null, 'no file yet in the host’s vault')
            await t.shots('file suggested')
            t.step('the host presses ✓')
            await controls(host).first().locator('.is-accept').click()
            await t.within(host, async () => (await fileOf(host, name)) === 'export const plan = 1', 6000, 'the file created in the host’s vault')
            await t.within(host, async () => (await markdownOf(host)).includes(`\`\`\`${name}\nexport const plan = 1\n\`\`\``), 6000, 'the fence in the host’s note')
            await t.within(host, () => host.evaluate((n) => [...document.querySelectorAll('.ezco-mde-body .cm-editor[data-fence]')].some((w) => w.querySelector('.cm-toolbar-input')?.value === n && (() => { const copy = w.querySelector('.cm-content')?.cloneNode(true); copy?.querySelectorAll('.cm-peer-caret, .cm-suggestion-controls, .cm-suggestion-ins, .cm-widgetBuffer').forEach((x) => x.remove()); return copy?.textContent })() === 'export const plan = 1'), name), 6000, 'a window named by the file, its code in it')
            await t.shots('accepted')
        },
    },
    {
        name: 'components-file-exists',
        tags: ['live', 'suggest', 'components', 'files'],
        async run(t) {
            const { host, peer } = await sharedPair(t, 'comment')
            await live(t, peer)
            // A file of the demo's vault the peer cannot see.
            const name = 'src/example.ts'
            const before = await fileOf(host, name)
            t.expect(before !== null, `the host’s vault has ${name}`)
            t.step(`the peer makes a fence named ${name}`)
            const code = `export const theirs = '${fresh()}'`
            await addFence(t, peer, name, code)
            await t.shots('fence typed')
            t.step('the host’s card says the name is taken')
            await t.within(host, async () => (await cardsOf(host)).some((c) => c.file === name && c.tag === 'a file of this name exists'), 8000, '“a file of this name exists”')
            await t.shots('conflict shown')
            t.step('✓ asks which to keep; the host keeps theirs as a conflict copy')
            await controls(host).first().locator('.is-accept').click()
            await t.within(host, () => host.evaluate(() => !!document.querySelector('.ezco-mde-suggestion-file-menu')), 4000, 'the menu: keep yours, or theirs as a copy')
            const rows = await host.evaluate(() => [...document.querySelectorAll('.ezco-mde-suggestion-file-menu button')].map((b) => b.textContent))
            t.log(`menu: ${JSON.stringify(rows)}`)
            await t.shot(host, 'menu')
            await host.keyboard.press('ArrowDown')
            await host.keyboard.press('Enter')
            await t.within(host, async () => /```src\/example \(conflict .+\)\.ts\n/.test(await markdownOf(host)), 6000, 'the fence named by the conflict copy')
            const copy = /```(src\/example \(conflict .+\)\.ts)/.exec(await markdownOf(host))?.[1]
            if (copy) await t.within(host, async () => (await fileOf(host, copy)) === code, 6000, 'the copy holds their code')
            t.eq(await fileOf(host, name), before, `${name} never written over`)
            await t.within(peer, async () => (await markdownOf(peer)) === (await markdownOf(host)), 6000, 'the peer’s note the same')
            await t.shots('copy kept')
        },
    },
    {
        name: 'components-live-edit',
        tags: ['live', 'components', 'files'],
        async run(t) {
            const { host, peer } = await sharedPair(t, 'edit')
            await live(t, peer)
            t.step('the peer adds items 4 and 5 (Can edit)')
            const [four, five] = [`Fourth ${fresh()}.`, `Fifth ${fresh()}.`]
            await addItems(t, peer, four, five)
            await t.within(host, async () => (await markdownOf(host)).includes(`4. ${four}\n5. ${five}`), 6000, 'the host’s note: 4. and 5.')
            t.expect((await listOf(host)).length === 5, 'five items in the host’s list')
            await t.shots('items in')
            const name = `ideas/live-${fresh()}.ts`
            t.step(`the peer makes ${name}, live`)
            await addFence(t, peer, name, 'export const live = 1')
            await t.within(host, async () => (await markdownOf(host)).includes(`\`\`\`${name}\nexport const live = 1\n\`\`\``), 6000, 'the host’s note: the fence, named')
            await t.within(host, () => host.evaluate((n) => [...document.querySelectorAll('.ezco-mde-body .cm-editor[data-fence]')].some((w) => w.querySelector('.cm-toolbar-input')?.value === n && (() => { const copy = w.querySelector('.cm-content')?.cloneNode(true); copy?.querySelectorAll('.cm-peer-caret, .cm-suggestion-controls, .cm-suggestion-ins, .cm-widgetBuffer').forEach((x) => x.remove()); return copy?.textContent })() === 'export const live = 1'), name), 6000, 'the host’s window named, the code in it')
            t.expect(!(await host.evaluate(() => !!document.querySelector('.ezco-mde-body .cm-search-results .cm-search-result'))), 'no dropdown opened on the host')
            // A file the share does not hold: proposed to the host, not
            // written until she presses ✓ (an edit grant covers the share's
            // documents, not her vault).
            await t.within(host, () => host.evaluate((n) => !!document.querySelector(`.ezco-mde-file-proposal[data-file="${n}"]`), name), 6000, 'the host sees the file proposed above the fence')
            t.eq(await fileOf(host, name), null, 'nothing written before the host consents')
            t.expect(!(await peer.evaluate(() => !!document.querySelector('.ezco-mde-file-proposal'))), 'nothing proposed to the peer')
            await t.shots('file proposed')
            await host.locator(`.ezco-mde-file-proposal[data-file="${name}"] .is-accept`).click()
            await t.within(host, async () => (await fileOf(host, name)) === 'export const live = 1', 8000, 'the file written to the host’s vault after ✓')
            await t.shots('fence in')
        },
    },
    {
        name: 'components-sample',
        tags: ['live', 'suggest', 'components'],
        async run(t) {
            const { host, peer } = await sharedPair(t, 'comment')
            await live(t, peer)
            const last = () => peer.locator('.ezco-mde-body ol > li').last().locator('p')
            const heading = `Heading ${fresh()}`
            t.step('a heading, suggested; ✓')
            await caretAtEnd(t, peer, last())
            await peer.keyboard.press('Enter')
            await peer.keyboard.press('Enter')
            await typeKeys(peer, `## ${heading}`)
            await t.within(host, () => host.evaluate((h) => [...document.querySelectorAll('.ezco-mde-body h2.ezco-mde-suggestion-ins')].some((el) => el.textContent.includes(h)), heading), 8000, 'drawn as a heading')
            await t.shots('heading suggested')
            await controls(host).first().locator('.is-accept').click()
            await t.within(host, async () => (await markdownOf(host)).includes(`## ${heading}`), 6000, 'the heading in the host’s note')
            t.step('a bold phrase, suggested; drawn bold; ✓ by the keyboard (↓ from the line’s end, Enter)')
            const bold = `bold ${fresh()}`
            await caretAtEnd(t, peer, peer.locator('.ezco-mde-body h2').last())
            await peer.keyboard.press('Enter')
            await typeKeys(peer, 'Some ')
            await peer.keyboard.press('Control+B')
            await typeKeys(peer, bold)
            await peer.keyboard.press('Control+B')
            await t.within(host, () => host.evaluate((b) => [...document.querySelectorAll('.ezco-mde-body .ezco-mde-suggestion-ins strong')].some((el) => el.textContent === b), bold), 8000, 'drawn bold')
            await t.shots('bold suggested')
            // ↓ from the end of the heading: the suggested paragraph stands
            // after it (a block of its own), its controls the next stop.
            await caretAtEnd(t, host, host.locator('.ezco-mde-body h2').last())
            t.log(`before ↓: ${await host.evaluate(() => { const v = window.editor.view; const { $head } = v.state.selection; return JSON.stringify({ head: $head.pos, parent: $head.parent.type.name, text: $head.parent.textContent.slice(-20), eot: v.endOfTextblock('down'), controls: [...v.dom.querySelectorAll('.ezco-mde-suggestion-controls')].map((d) => v.posAtDOM(d, 0)), after: $head.after() }) })}`)
            await host.keyboard.press('ArrowDown')
            await t.within(host, () => host.evaluate(() => document.activeElement?.classList.contains('is-accept')), 3000, '↓ to ✓')
            await t.shot(host, 'accept focused')
            await host.keyboard.press('Enter')
            await t.within(host, async () => (await markdownOf(host)).includes(`Some **${bold}**`), 6000, 'the bold phrase in the host’s note')
            t.step('a sentence, suggested; × rejects it on both sides')
            const words = sentence('Peer')
            await typeAt(peer, peer.locator('.ezco-mde-body p').filter({ hasText: bold }).last(), words)
            await t.within(host, async () => (await controls(host).count()) === 1, 8000, 'controls for it')
            await t.shots('sentence suggested')
            await controls(host).first().locator('.is-reject').click()
            await t.within(peer, async () => !(await textOf(peer)).includes(words.trim()), 8000, 'gone from the peer’s note')
            await t.within(host, async () => (await controls(host).count()) === 0 && !(await textOf(host)).includes(words.trim()), 6000, 'gone from the host’s')
            await t.shots('rejected')
        },
    },
    {
        // The boundary stream's second acceptance pass: Enter at the end of
        // item 1 and a word; the host drew the word in bold at the start of
        // item 2, with no new item.
        name: 'components-item-in-the-middle',
        tags: ['live', 'suggest', 'components'],
        async run(t) {
            const { host, peer } = await sharedPair(t, 'comment')
            await live(t, peer)
            const word = `middle${fresh()}`
            t.step('the peer: end of item 1, Enter, a word')
            await caretAtEnd(t, peer, items(peer).nth(0).locator('p'))
            await peer.keyboard.press('Enter')
            await typeKeys(peer, word)
            await t.shots('typed')
            t.step('the host: a new suggested item 2, item 2 untouched')
            await t.within(host, async () => {
                const list = await listOf(host)
                return list.length === 4 && list[1][0] && list[1][1].startsWith(word) && !list[2][0] && list[2][1].startsWith('Open the link')
            }, 8000, 'a suggested item 2 holding the word, the old item 2 as it was')
            t.log(`host's list: ${JSON.stringify(await listOf(host))}`)
            t.expect(!(await host.evaluate((w) => [...document.querySelectorAll('.ezco-mde-body strong .ezco-mde-suggestion-ins, .ezco-mde-body li p > .ezco-mde-suggestion-ins')].some((el) => el.textContent.includes(w)), word)), 'the word not drawn inside an existing item')
            await t.shots('suggested')
            t.step('✓')
            await controls(host).first().locator('.is-accept').click()
            await t.within(host, async () => /1\. \*\*Share it\*\*[^\n]*\n2\. middle\w+\n3\. \*\*Open the link/.test(await markdownOf(host)), 6000, 'the host’s note: the word as item 2')
            await t.within(peer, async () => (await markdownOf(peer)) === (await markdownOf(host)), 6000, 'the peer’s note the same')
            await t.shots('accepted')
        },
    },
]
