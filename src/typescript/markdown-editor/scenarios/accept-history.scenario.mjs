// SPDX-License-Identifier: AGPL-3.0-only
// ==============================================================================
// Stream `history` (mission 5): the document history panel
// ==============================================================================
//
// The maintainer's item: a timeline of the note's changes and who made
// them, in a panel like the comments panel; an entry selected shows what it
// added and removed as suggestions are drawn; the panel restores a point
// and undoes one change alone (docs/agent-2026-10-26/m5-history.md).
//
// - `history-0-plain-demo`: the demo as it opens (test.md, not shared):
//   its saves listed (the panel records each as a version), one restored.
// - `history-1-versions-shown`: two saves, the panel by its key (⌥⌘Y as
//   Ctrl+Alt+Y), newest first with who and what; ↓ and Enter show the
//   older entry in place of the note (its words drawn as inserted), Escape
//   puts it away (the note back), Escape again closes the panel.
// - `history-2-restore`: an older entry restored: the note's text is that
//   point's, written as a new entry ("Restored the text of …"); the log
//   only grows (the older entries are all still there).
// - `history-3-undo-one`: one change undone under a later one elsewhere:
//   its words go, the later words stay.
// - `history-4-undo-touched`: one change undone after a later change
//   rewrote its words: refused, saying so, the note unchanged; and an entry
//   of two parts, one touched since: the other part undone, the touched one
//   named.
// - `history-5-live-two-people`: shared to edit, both type: each side's
//   panel names both writers; the peer's entry shown on the host's side;
//   the peer restores a point and both notes read it.
// - `history-5b-live-undo-one`: the host undoes the peer's change alone,
//   between two of its own: both notes lose the peer's words, keep the rest.
// - `history-6-reader-may-not-restore`: shared to read: the peer sees the
//   history from the share on (none of the host's versions before it), an
//   entry shown, and no Restore or Undo (the refusal said).
// - `history-6b-commenter-may-not-restore`: shared to comment: the same,
//   "Commenting only…".
// - `history-7-one-panel-at-a-time`: the comments panel out (⌘⇧M), then the
//   history: the comments panel goes; ⌘⇧M again: the history goes.
// - `history-8-shots-<width>`: the panel and an entry shown, light and
//   dark (`--dark`), at 1400 and 1000 (for the record).
// - `history-critic-*` (the critic's): a partial undo keeps the note's
//   fences closed; a restore of the note leaves the files its named fences
//   show alone.
// - `history-accept-*` (the acceptance pass, 2026-11-06): the four parts
//   by palette, mouse and real typing, plain and live, with neighbours
//   (a reload; a list; restoring back; a reader's bounds; undoing a
//   deletion; undoing an undo beside a named fence's edit).

import { waitFor, idle, settled, stateOf, sentence, sharedPair, typeAt, markdownOf, drawn, frames, typeKeys, selectionRead, clickOn, openFile, fileOpen, pasteIntoNote, runCommand } from './lib.mjs'

// ------------------------------------------------------------------------------
// Helpers
// ------------------------------------------------------------------------------

/** The history panel's state (testing.ts's `history`). */
const historyOf = async (page) => (await stateOf(page))?.history ?? null

/** The note's last paragraph with text (the sharing note ends with an empty one). */
const lastParagraph = (page) => page.locator('.ezco-mde-body-host > .ezco-mde-body p').filter({ hasText: /\S/ }).last()

/** Type at the end of the note's last paragraph, then wait for the save. */
async function typeAtEnd(page, text) {
    await typeAt(page, lastParagraph(page), text)
    await waitFor(page, async () => (await markdownOf(page)).includes(text.trim()), 5000, `“${text.trim()}” to be in the note`)
    await idle(page)
}

/** The panel's key: ⌥⌘Y (Ctrl+Alt+Y here), pressed with the note focused. */
async function openHistory(page, { entries = 1 } = {}) {
    const focused = await page.evaluate(() => window.editor.view.hasFocus())
    if (!focused) {
        await clickOn(page, lastParagraph(page))
        await selectionRead(page)
    }
    await page.keyboard.press('Control+Alt+KeyY')
    await waitFor(page, async () => {
        const h = await historyOf(page)
        return h?.open && !h.busy && h.entries.length >= entries
    }, 10_000, `the history panel to list ${entries} entries`)
    await drawn(page)
}

/** ↓ from the focused entry until the one whose quote holds `words`, then Enter. */
async function showEntryWith(t, page, words) {
    const h = await historyOf(page)
    const index = h.entries.findIndex((e) => e.excerpt.includes(words))
    t.expect(index >= 0, `an entry quotes “${words}” (${h.entries.map((e) => e.excerpt).join(' | ')})`)
    if (index < 0) return null
    // From wherever the focus is in the list.
    const at = Math.max(0, h.entries.findIndex((e) => e.id === h.selected))
    for (let i = at; i < index; i++) await page.keyboard.press('ArrowDown')
    for (let i = at; i > index; i--) await page.keyboard.press('ArrowUp')
    await page.keyboard.press('Enter')
    await waitFor(page, async () => (await historyOf(page))?.shown === h.entries[index].id, 5000, 'the entry to be shown')
    await drawn(page)
    return h.entries[index]
}

/** The entry shown, as drawn: inserted and struck text in the copy, and whether the note is hidden. */
const shownOf = (page) =>
    page.evaluate(() => {
        const preview = document.querySelector('.ezco-mde-history-preview')
        const note = window.editor.view.dom
        return {
            preview: !!preview && preview.getBoundingClientRect().height > 0,
            noteHidden: note.getBoundingClientRect().height === 0,
            inserted: [...(preview?.querySelectorAll('.ezco-mde-suggestion-ins') ?? [])].map((n) => n.textContent).join('|'),
            struck: [...(preview?.querySelectorAll('.ezco-mde-suggestion-del') ?? [])].map((n) => n.textContent).join('|'),
            acts: [...document.querySelectorAll('.ezco-mde-history-entry.is-shown .ezco-mde-history-acts button')].map((b) => b.textContent),
            note: document.querySelector('.ezco-mde-history-entry.is-shown .ezco-mde-history-acts .ezco-mde-history-note:not(.is-said)')?.textContent ?? null,
        }
    })

/** Press an act of the entry shown, by Enter (to the acts), → to it, Enter. */
async function pressAct(page, label) {
    // Enter on the shown entry goes to its first act.
    await page.keyboard.press('Enter')
    for (let i = 0; i < 3; i++) {
        const focused = await page.evaluate(() => document.activeElement?.textContent ?? '')
        if (focused === label) break
        await page.keyboard.press('ArrowRight')
    }
    const focused = await page.evaluate(() => document.activeElement?.textContent ?? '')
    if (focused !== label) throw new Error(`the act “${label}” did not take the focus (${focused})`)
    const writes = (await historyOf(page)).writes
    const message = (await historyOf(page)).message
    await page.keyboard.press('Enter')
    await waitFor(page, async () => {
        const h = await historyOf(page)
        return !h.busy && (h.writes > writes || h.message !== message)
    }, 10_000, `“${label}” to be done`)
    await idle(page)
}

// ------------------------------------------------------------------------------
// The acceptance pass (2026-11-06): the maintainer's items, by mouse and keys
// ------------------------------------------------------------------------------
//
// `history-accept-*`: the item's four parts done as the maintainer would on
// the demo (the panel by the palette, entries and acts by the mouse, real
// typing in bursts, two browsers on one share), and at most three
// neighbours per part (docs/agent-2026-10-26/m5-acceptance.md, "history").

/** The box of the first drawn occurrence of `word` in the note (reading only). */
const wordBox = (page, word) =>
    page.evaluate((w) => {
        const root = window.editor.view.dom
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
            const i = n.textContent.indexOf(w)
            if (i < 0) continue
            const range = document.createRange()
            range.setStart(n, i)
            range.setEnd(n, i + w.length)
            const r = range.getBoundingClientRect()
            return { x: r.x, y: r.y, width: r.width, height: r.height }
        }
        return null
    }, word)

/** Double-click `word` in the note (a word selected as a hand selects it). */
async function selectWord(page, word) {
    let box = await wordBox(page, word)
    if (!box) throw new Error(`“${word}” is not drawn in the note`)
    // Until it stands still: a block above can still grow a moment after
    // the scroll (lib.mjs's typeAt says which), and the double-click then
    // lands lines above the word.
    for (let tries = 0; tries < 10; tries++) {
        await frames(page)
        const again = await wordBox(page, word)
        if (again && again.x === box.x && again.y === box.y) break
        box = again ?? box
    }
    await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2)
    await selectionRead(page)
    await waitFor(page, () => page.evaluate((w) => {
        const { from, to } = window.editor.state.selection
        return window.editor.state.doc.textBetween(from, to).trim() === w
    }, word), 3000, `“${word}” selected`)
}

/** Click the entry whose quote holds `words`; until it is shown. */
async function clickEntry(t, page, words) {
    const h = await historyOf(page)
    const entry = h.entries.find((e) => e.excerpt.includes(words))
    t.expect(!!entry, `an entry quotes “${words}” (${h.entries.map((e) => `${e.name}: ${e.excerpt}`).join(' | ')})`)
    if (!entry) return null
    await clickOn(page, page.locator(`.ezco-mde-history-entry[data-entry="${entry.id}"]`))
    await waitFor(page, async () => (await historyOf(page))?.shown === entry.id, 5000, 'the clicked entry to be shown')
    await drawn(page)
    return entry
}

/** Click the act `label` of the entry shown; until it is done or said. */
async function clickAct(page, label) {
    const before = await historyOf(page)
    const button = page.locator('.ezco-mde-history-entry.is-shown .ezco-mde-history-acts button', { hasText: label })
    await clickOn(page, button)
    await waitFor(page, async () => {
        const h = await historyOf(page)
        return !h.busy && (h.writes > before.writes || h.message !== before.message)
    }, 10_000, `“${label}” to be done`)
    await idle(page)
}

/** Whether the first drawn change of the entry shown is inside the window (the copy scrolled to it). */
const changeInView = (page) =>
    page.evaluate(() => {
        const mark = document.querySelector('.ezco-mde-history-preview .ezco-mde-suggestion-ins, .ezco-mde-history-preview .ezco-mde-suggestion-del')
        if (!mark) return null
        const r = mark.getBoundingClientRect()
        return r.bottom > 0 && r.top < window.innerHeight
    })

/** Every file of the page's vault but `except`, path to text (reading only). */
const vaultFiles = (page, except) =>
    page.evaluate(async (skip) => {
        const fs = window.editor.storage.persistence.options.fs
        const out = {}
        const walk = async (dir) => {
            // readDir: [name, type] pairs (storage's FileType: 1 a file, 2 a directory).
            for (const [name, type] of await fs.readDir(dir || '/')) {
                const path = dir ? `${dir}/${name}` : name
                if (path === skip || name.startsWith('.')) continue
                if (type === 2) await walk(path)
                else if (type === 1) out[path] = String(await fs.readFile(path))
            }
        }
        await walk('')
        return out
    }, except)

/** The paths whose text differs between two `vaultFiles`. */
const changedFiles = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k])

const acceptance = [
    {
        // (a) + (b), plain demo: three bursts of typing (one adds, one
        // replaces a word, one deletes), the panel by the palette, each
        // entry clicked: what it added drawn as put in, what it took out
        // struck.
        name: 'history-accept-a-plain-bursts',
        tags: ['history', 'accept'],
        async run(t) {
            const page = await t.side('plain', '')
            await idle(page)
            t.log('fs methods', await page.evaluate(() => {
                const fs = window.editor.storage.persistence.options.fs
                const names = new Set(Object.keys(fs))
                for (let p = Object.getPrototypeOf(fs); p && p !== Object.prototype; p = Object.getPrototypeOf(p)) Object.getOwnPropertyNames(p).forEach((n) => names.add(n))
                return [...names].join(',')
            }))
            const tag = Math.random().toString(36).slice(2, 6)
            const added = ` Plum ${tag} orchard notes for spring.`
            t.step('burst 1: a sentence typed at the end')
            await typeAtEnd(page, added)
            t.step('burst 2: “orchard” replaced by “garden” (double-click, type)')
            await selectWord(page, 'orchard')
            await typeKeys(page, 'garden')
            await waitFor(page, async () => (await markdownOf(page)).includes(`${tag} garden notes`), 5000, 'the word replaced')
            await idle(page)
            t.step('burst 3: “ for spring” taken out by Backspace')
            await typeAt(page, lastParagraph(page), '')
            await page.keyboard.press('ArrowLeft')
            for (let i = 0; i < ' for spring'.length; i++) await page.keyboard.press('Backspace')
            await drawn(page)
            await waitFor(page, async () => (await markdownOf(page)).includes(`${tag} garden notes.`), 5000, 'the words taken out')
            await idle(page)
            t.step('the palette’s Toggle history panel')
            await runCommand(page, 'Toggle history panel')
            await waitFor(page, async () => { const h = await historyOf(page); return h?.open && !h.busy && h.entries.length >= 2 }, 10_000, 'the panel listing entries')
            await drawn(page)
            const h = await historyOf(page)
            t.log(JSON.stringify(h.entries.map((e) => [e.name, e.when, e.added, e.removed, e.excerpt.slice(0, 60)])))
            t.expect(h.entries.every((e) => e.name === 'You'), 'each entry names who: You')
            const rows = await page.evaluate(() => [...document.querySelectorAll('.ezco-mde-history-entry')].map((n) => n.textContent))
            t.log('rows', JSON.stringify(rows.slice(0, 4)))
            t.expect(rows.length === h.entries.length, 'a row per entry drawn')
            await t.shot(page, 'panel')
            t.step('the replacement clicked: “garden” put in, “orchard” struck')
            const replaced = h.entries.find((e) => e.excerpt.includes('garden'))
            t.expect(!!replaced, 'an entry for the replacement')
            if (replaced) {
                await clickOn(page, page.locator(`.ezco-mde-history-entry[data-entry="${replaced.id}"]`))
                await waitFor(page, async () => (await historyOf(page))?.shown === replaced.id, 5000, 'shown')
                await drawn(page)
                const s = await shownOf(page)
                t.log(JSON.stringify(s))
                t.expect(s.preview && s.noteHidden, 'the copy in the note’s place')
                t.expect(s.inserted.includes('garden'), `“garden” drawn as put in (${s.inserted})`)
                t.expect(s.struck.includes('orchard'), `“orchard” struck (${s.struck})`)
                await idle(page)
                t.eq(await changeInView(page), true, 'the change in view (the copy scrolled to it)')
                await t.shot(page, 'replacement')
            }
            t.step('the deletion clicked: “for spring” struck, nothing put in')
            const deleted = h.entries.find((e) => e.removed > 0 && e.added === 0)
            t.expect(!!deleted, `an entry for the deletion (${h.entries.map((e) => `${e.added}/${e.removed}`).join(', ')})`)
            if (deleted) {
                await clickOn(page, page.locator(`.ezco-mde-history-entry[data-entry="${deleted.id}"]`))
                await waitFor(page, async () => (await historyOf(page))?.shown === deleted.id, 5000, 'shown')
                await drawn(page)
                const s = await shownOf(page)
                t.log(JSON.stringify(s))
                t.expect(s.struck.includes('for spring'), `“for spring” struck (${s.struck})`)
                t.eq(s.inserted, '', 'nothing drawn as put in')
                await t.shot(page, 'deletion')
            }
            t.step('the note itself unchanged by looking')
            await page.keyboard.press('Escape')
            await waitFor(page, async () => (await historyOf(page)).shown === null, 3000, 'put away')
            t.expect((await markdownOf(page)).includes(`${tag} garden notes.`), 'the note as typed')
        },
    },
    {
        // (a) neighbour: the history after a reload (the maintainer comes
        // back to the note): the entries typed before are still listed.
        name: 'history-accept-a-after-reload',
        tags: ['history', 'accept'],
        async run(t) {
            const page = await t.side('plain', '')
            await idle(page)
            const words = sentence('Kept')
            await typeAtEnd(page, words)
            await openHistory(page, { entries: 1 })
            const before = (await historyOf(page)).entries.length
            t.step('reload')
            await page.reload()
            await waitFor(page, async () => !!(await stateOf(page)) && !(await stateOf(page)).file?.loading, 30_000, 'the note back')
            await idle(page)
            await openHistory(page, { entries: 1 })
            const h = await historyOf(page)
            t.log(JSON.stringify(h.entries.map((e) => [e.added, e.removed, e.restores, e.excerpt.slice(0, 40)])))
            t.log('note has the words', (await markdownOf(page)).includes(words.trim()))
            t.expect(h.entries.some((e) => e.excerpt.includes(words.trim().slice(0, 12))), 'the typed entry still listed after a reload')
            // The plain demo writes its seeds again on a load: test.md as
            // seeded, which the panel lists as a restore of “Created the
            // note” (the typed words out). Not the history's doing.
            t.expect(!!h.entries[0]?.restores || (await markdownOf(page)).includes(words.trim()), 'the reload’s re-seeding listed as a restore (or the words kept)')
            t.expect(h.entries.length >= before, `as many entries as before (${before} → ${h.entries.length})`)
            await t.shot(page, 'after-reload')
        },
    },
    {
        // (b) neighbour: a change in a list (typed as a list: "- " and two
        // items) and in a heading: shown as blocks put in; undoing it
        // leaves the Markdown as it was before, no stray marker.
        name: 'history-accept-b-list-shown-and-undone',
        tags: ['history', 'accept'],
        async run(t) {
            const page = await t.side('plain', '')
            await idle(page)
            const tag = Math.random().toString(36).slice(2, 6)
            const original = await markdownOf(page)
            const files = await vaultFiles(page, 'test.md')
            t.step('a list typed at the end')
            await typeAt(page, lastParagraph(page), '')
            await page.keyboard.press('End')
            await page.keyboard.press('Enter')
            await typeKeys(page, `- apples ${tag}`)
            await page.keyboard.press('Enter')
            await typeKeys(page, `pears ${tag}`)
            await drawn(page)
            await waitFor(page, async () => (await markdownOf(page)).includes(`pears ${tag}`), 5000, 'the list in')
            await idle(page)
            t.log(JSON.stringify((await markdownOf(page)).slice(-120)))
            await openHistory(page, { entries: 1 })
            const entry = await clickEntry(t, page, `apples ${tag}`)
            const drawnList = await page.evaluate(() => {
                const p = document.querySelector('.ezco-mde-history-preview')
                return [...(p?.querySelectorAll('li') ?? [])].filter((li) => li.closest('.ezco-mde-suggestion-ins, [class*="suggest"]') || li.querySelector('.ezco-mde-suggestion-ins')).map((li) => li.textContent)
            })
            t.log(JSON.stringify(drawnList))
            t.expect(drawnList.some((x) => x.includes('apples')) && drawnList.some((x) => x.includes('pears')), `the items drawn as put in (${drawnList})`)
            await idle(page)
            t.eq(await changeInView(page), true, 'the change in view (the copy scrolled to it)')
            await t.shot(page, 'list-shown')
            if (!entry) return
            t.step('undone by the mouse')
            await clickAct(page, 'Undo this change')
            const after = await markdownOf(page)
            t.log(JSON.stringify(after.slice(-120)), (await historyOf(page)).message)
            t.expect(!after.includes('apples') && !after.includes('pears'), 'the list gone')
            t.eq(after.trimEnd(), original.trimEnd(), 'the note’s Markdown as before the list')
            t.eq(changedFiles(files, await vaultFiles(page, 'test.md')), [], 'no other file changed')
            await t.shot(page, 'list-undone')
        },
    },
    {
        // (b) + (c) live: host, peer, host type in turn; the peer clicks the
        // host's first entry (drawn on its side), restores it by the mouse;
        // both read it, the restore is a new entry on both sides, the older
        // ones still listed; the peer's ⌘Z takes it back on both.
        name: 'history-accept-c-live-revert-and-take-back',
        tags: ['history', 'accept', 'live'],
        async run(t) {
            const { host, peer } = await sharedPair(t, 'edit')
            const one = sentence('Hal')
            const two = sentence('Pia')
            const three = sentence('Hal again')
            t.step('host, peer, host type in turn')
            await typeAtEnd(host, one)
            await t.settled([host, peer])
            await typeAtEnd(peer, two)
            await t.settled([host, peer])
            await typeAt(host, host.locator('.ezco-mde-body-host > .ezco-mde-body p').filter({ hasText: /\S/ }).first(), three)
            await idle(host)
            await t.settled([host, peer])
            await runCommand(peer, 'Toggle history panel')
            await waitFor(peer, async () => { const h = await historyOf(peer); return h?.open && !h.busy && h.entries.length >= 3 }, 10_000, 'the peer’s panel')
            await openHistory(host, { entries: 3 })
            for (const [side, page] of [['host', host], ['peer', peer]]) {
                const h = await historyOf(page)
                t.log(side, JSON.stringify(h.entries.map((e) => [e.name, e.source, e.excerpt.slice(0, 40)])))
                t.log(side, 'carets', JSON.stringify((await stateOf(page)).live?.people ?? null).slice(0, 300))
                const names = new Set(h.entries.filter((e) => e.source === 'live').map((e) => e.name))
                t.expect(names.size >= 2, `${side}: two writers named (${[...names]})`)
            }
            await t.shots('both-panels')
            t.step('the peer clicks the host’s first entry and restores it')
            const before = (await historyOf(peer)).entries.map((e) => e.id)
            const entry = await clickEntry(t, peer, one.trim().slice(0, 12))
            const s = await shownOf(peer)
            t.expect(s.inserted.includes(one.trim()), `the host’s words drawn as put in on the peer’s side (${s.inserted})`)
            await t.shots('entry-on-peer')
            if (!entry) return
            await clickAct(peer, 'Restore this version')
            await t.settled([host, peer])
            for (const [side, page] of [['host', host], ['peer', peer]]) {
                const text = await markdownOf(page)
                t.expect(text.includes(one.trim()) && !text.includes(two.trim()) && !text.includes(three.trim()), `${side}: the note as after the host’s first words`)
            }
            await waitFor(host, async () => (await historyOf(host)).entries.some((e) => e.restores), 5000, 'the host to list the restore')
            const ph = await historyOf(peer)
            t.expect(before.every((id) => ph.entries.some((e) => e.id === id)), 'the peer’s log only grew')
            t.expect(!!ph.entries[0]?.restores, 'the newest entry is the restore')
            await t.shots('restored')
            t.step('the peer’s ⌘Z in the note takes the restore back')
            await peer.keyboard.press('Escape')
            await peer.keyboard.press('Escape')
            await waitFor(peer, async () => !(await historyOf(peer)).open, 3000, 'the peer’s panel closed')
            await clickOn(peer, lastParagraph(peer))
            await selectionRead(peer)
            await peer.keyboard.press('Control+KeyZ')
            await drawn(peer)
            await idle(peer)
            await t.settled([host, peer])
            for (const [side, page] of [['host', host], ['peer', peer]]) {
                const text = await markdownOf(page)
                t.expect(text.includes(two.trim()) && text.includes(three.trim()), `${side}: ⌘Z brought the later words back`)
            }
            await t.shots('taken-back')
        },
    },
    {
        // (c) neighbour: restore the restore away: the entry before the
        // restore restored, the note as it was at the end (plain demo), and
        // no other file of the vault changed by either.
        name: 'history-accept-c-restore-then-restore-back',
        tags: ['history', 'accept'],
        async run(t) {
            const page = await t.side('plain', '')
            await idle(page)
            const one = sentence('Ivo')
            const two = sentence('Ivo later')
            await typeAtEnd(page, one)
            await typeAtEnd(page, two)
            const full = await markdownOf(page)
            const files = await vaultFiles(page, 'test.md')
            await openHistory(page, { entries: 2 })
            const newest = (await historyOf(page)).entries[0]
            t.step('restore the first')
            await clickEntry(t, page, one.trim().slice(0, 12))
            await clickAct(page, 'Restore this version')
            t.expect(!(await markdownOf(page)).includes(two.trim()), 'restored')
            await waitFor(page, async () => (await historyOf(page)).entries.some((e) => e.restores), 5000, 'the restore listed')
            t.step('restore the entry before the restore (the end of the typing)')
            await clickOn(page, page.locator(`.ezco-mde-history-entry[data-entry="${newest.id}"]`))
            await waitFor(page, async () => (await historyOf(page))?.shown === newest.id, 5000, 'shown')
            await drawn(page)
            await clickAct(page, 'Restore this version')
            t.eq(await markdownOf(page), full, 'the note exactly as at the end of the typing')
            const h = await historyOf(page)
            t.expect(h.entries.filter((e) => e.restores).length >= 2, 'two restores listed')
            t.eq(changedFiles(files, await vaultFiles(page, 'test.md')), [], 'no other file changed')
            await t.shot(page, 'restored-back')
        },
    },
    {
        // (c) neighbour, the share's bounds: words typed and taken out
        // before sharing must not reach a reader through the history;
        // the reader has no Restore/Undo, by click or by key.
        name: 'history-accept-c-reader-bounds',
        tags: ['history', 'accept', 'live'],
        async run(t) {
            const host = await t.host()
            const secret = `Secret${Math.random().toString(36).slice(2, 7)}`
            t.step('the host types a secret, saves, takes it out, saves')
            await typeAtEnd(host, ` ${secret} code here.`)
            await selectWord(host, secret)
            await host.keyboard.press('Backspace')
            await drawn(host)
            await waitFor(host, async () => !(await markdownOf(host)).includes(secret), 5000, 'the secret out')
            await idle(host)
            const { peer } = await sharedPair(t, 'read')
            await t.settled([host, peer])
            const after = sentence('Host after')
            await typeAtEnd(host, after)
            await t.settled([host, peer])
            // By its key (⌥⌘Y): the palette's key needs the note focused, and
            // a reader's note did not take the focus from a click (SESSION.md).
            await openHistory(peer, { entries: 1 })
            let h = await historyOf(peer)
            t.log(JSON.stringify(h.entries.map((e) => [e.name, e.source, e.excerpt.slice(0, 50)])))
            t.expect(!JSON.stringify(h.entries).includes(secret), 'the secret in no entry of the reader’s')
            t.step('each entry clicked: the secret in none drawn')
            for (const e of h.entries) {
                await clickOn(peer, peer.locator(`.ezco-mde-history-entry[data-entry="${e.id}"]`))
                await waitFor(peer, async () => (await historyOf(peer))?.shown === e.id, 5000, 'shown')
                await drawn(peer)
                const text = await peer.evaluate(() => document.querySelector('.ezco-mde-history-preview')?.textContent ?? '')
                t.expect(!text.includes(secret), `entry “${e.excerpt.slice(0, 20)}”: no secret drawn`)
                const s = await shownOf(peer)
                t.eq(s.acts, [], 'no acts for a reader')
            }
            t.expect(h.entries.some((e) => e.excerpt.includes(after.trim().slice(0, 12))), 'the host’s later words listed for the reader')
            await t.shots('reader')
            // (The reader's palette is not tried: a read-only note does not
            // take the focus its key needs; outside this item.)
            await peer.keyboard.press('Escape')
            await peer.keyboard.press('Escape')
            const before = await markdownOf(host)
            t.step('Ctrl+Z on the reader’s side writes nothing')
            await peer.keyboard.press('Control+KeyZ')
            await t.settled([host, peer])
            t.eq(await markdownOf(host), before, 'the host’s note unchanged')
            h = await historyOf(peer)
            t.eq(h.writes, 0, 'nothing written by the reader')
        },
    },
    {
        // (d) live, later change touching the same text: the peer types a
        // sentence; the host replaces one of its words; the host undoes the
        // peer's change: the rest of its words go on both sides, the host's
        // word stays and is named.
        name: 'history-accept-d-live-undo-touched',
        tags: ['history', 'accept', 'live'],
        async run(t) {
            const { host, peer } = await sharedPair(t, 'edit')
            const tag = Math.random().toString(36).slice(2, 6)
            const peerWords = ` Quince ${tag} ripens late in autumn.`
            t.step('the peer types a sentence')
            await typeAtEnd(peer, peerWords)
            await t.settled([host, peer])
            t.step('the host replaces “late” by “early”')
            await selectWord(host, 'late')
            await typeKeys(host, 'early')
            await waitFor(host, async () => (await markdownOf(host)).includes('ripens early in'), 5000, 'replaced')
            await idle(host)
            await t.settled([host, peer])
            await openHistory(host, { entries: 2 })
            t.log(JSON.stringify((await historyOf(host)).entries.map((e) => [e.name, e.excerpt.slice(0, 50)])))
            t.step('the host undoes the peer’s change')
            const entry = await clickEntry(t, host, `Quince ${tag}`)
            if (!entry) return
            await clickAct(host, 'Undo this change')
            await t.settled([host, peer])
            const msg = (await historyOf(host)).message
            t.log('said', msg)
            for (const [side, page] of [['host', host], ['peer', peer]]) {
                const text = await markdownOf(page)
                t.log(side, JSON.stringify(text.slice(-100)))
                t.expect(!text.includes(`Quince ${tag}`), `${side}: the peer’s untouched words gone`)
                t.expect(text.includes('early'), `${side}: the host’s later word kept`)
            }
            t.expect(/Undone in part/.test(msg ?? '') && /early|late/.test(msg ?? ''), `the touched part named (${msg})`)
            await t.shots('undone-touched')
        },
    },
    {
        // (d) neighbour: undo a deletion: the words come back where they
        // were, with a later change elsewhere kept (plain demo); no other
        // file changed.
        name: 'history-accept-d-undo-a-deletion',
        tags: ['history', 'accept'],
        async run(t) {
            const page = await t.side('plain', '')
            await idle(page)
            const tag = Math.random().toString(36).slice(2, 6)
            await typeAtEnd(page, ` Fig ${tag} tree by the wall.`)
            const withWords = await markdownOf(page)
            const files = await vaultFiles(page, 'test.md')
            t.step('“by the wall” taken out, then a word typed in the first paragraph')
            await typeAt(page, lastParagraph(page), '')
            await page.keyboard.press('ArrowLeft')
            for (let i = 0; i < ' by the wall'.length; i++) await page.keyboard.press('Backspace')
            await drawn(page)
            await idle(page)
            const top = page.locator('.ezco-mde-body-host > .ezco-mde-body p').filter({ hasText: /\S/ }).first()
            await typeAt(page, top, ` olive${tag}`)
            await idle(page)
            await openHistory(page, { entries: 3 })
            const h = await historyOf(page)
            t.log(JSON.stringify(h.entries.map((e) => [e.added, e.removed, e.excerpt.slice(0, 40)])))
            const del = h.entries.find((e) => e.removed > 0 && e.excerpt.includes('wall'))
            t.expect(!!del, 'an entry for the deletion')
            if (!del) return
            await clickOn(page, page.locator(`.ezco-mde-history-entry[data-entry="${del.id}"]`))
            await waitFor(page, async () => (await historyOf(page))?.shown === del.id, 5000, 'shown')
            await drawn(page)
            await clickAct(page, 'Undo this change')
            const after = await markdownOf(page)
            t.log((await historyOf(page)).message)
            t.expect(after.includes(`Fig ${tag} tree by the wall.`), 'the words back where they were')
            t.expect(after.includes(`olive${tag}`), 'the later word kept')
            t.eq(after.replace(` olive${tag}`, ''), withWords, 'otherwise the Markdown as before the deletion')
            t.eq(changedFiles(files, await vaultFiles(page, 'test.md')), [], 'no other file changed')
            await t.shot(page, 'deletion-undone')
        },
    },
    {
        // (d) neighbour: undo an undo (the panel's own entry for it), and a
        // change in a named fence's code alongside prose: undoing the
        // prose's entry leaves the fence's file as it is.
        name: 'history-accept-d-undo-the-undo-and-fence-file',
        tags: ['history', 'accept'],
        async run(t) {
            const page = await t.side('plain', '')
            await idle(page)
            const words = sentence('Nia')
            await typeAtEnd(page, words)
            t.step('a line typed into the first named fence’s code')
            // A named fence: the one drawing src/App.tsx (its first line's text found in the drawn code).
            const firstLine = (await page.evaluate(async () => String(await window.editor.storage.persistence.options.fs.readFile('src/App.tsx')))).split('\n').find((l) => l.trim().length > 8).trim()
            const line = page.locator('.ezco-mde-body .cm-content .cm-line', { hasText: firstLine }).first()
            const hasFence = (await line.count()) > 0
            t.expect(hasFence, 'a fence drawn in test.md')
            const marker = `// fence ${Math.random().toString(36).slice(2, 6)}`
            if (hasFence) {
                await clickOn(page, line)
                await page.keyboard.press('Home')
                await typeKeys(page, marker)
                await page.keyboard.press('Enter')
                await drawn(page)
                await idle(page)
            }
            const files = await vaultFiles(page, 'test.md')
            const changedByFence = Object.entries(files).filter(([, v]) => v.includes(marker)).map(([k]) => k)
            t.log('fence file', JSON.stringify(changedByFence))
            t.expect(changedByFence.includes('src/App.tsx'), 'the line written to the fence’s file')
            await openHistory(page, { entries: 1 })
            t.log(JSON.stringify((await historyOf(page)).entries.map((e) => [e.added, e.removed, e.excerpt.slice(0, 40)])))
            t.step('the prose’s entry undone, then the undo undone')
            await clickEntry(t, page, words.trim().slice(0, 12))
            await clickAct(page, 'Undo this change')
            t.expect(!(await markdownOf(page)).includes(words.trim()), 'the words gone')
            t.eq(changedFiles(files, await vaultFiles(page, 'test.md')), [], 'no other file changed by the undo (the fence’s file keeps its line)')
            await waitFor(page, async () => (await historyOf(page)).entries.length >= 2, 5000, 'the undo listed')
            const undoEntry = (await historyOf(page)).entries[0]
            t.log('undo entry', JSON.stringify(undoEntry))
            await clickOn(page, page.locator(`.ezco-mde-history-entry[data-entry="${undoEntry.id}"]`))
            await waitFor(page, async () => (await historyOf(page))?.shown === undoEntry.id, 5000, 'the undo shown')
            await drawn(page)
            const s = await shownOf(page)
            t.expect(s.struck.includes(words.trim().slice(0, 12)), `the undo drawn as taking the words out (${s.struck})`)
            await clickAct(page, 'Undo this change')
            t.expect((await markdownOf(page)).includes(words.trim()), 'the words back')
            t.eq(changedFiles(files, await vaultFiles(page, 'test.md')), [], 'no other file changed')
            await t.shot(page, 'undo-undone')
        },
    },
]

// ------------------------------------------------------------------------------
// The scenarios
// ------------------------------------------------------------------------------

export const scenarios = [
    {
        // The demo as it opens (test.md, no sharing): its saves do not go
        // through the version log, which the history panel is given to
        // read (`history: { versions }`) and records each save in.
        name: 'history-0-plain-demo',
        tags: ['history'],
        async run(t) {
            const page = await t.side('plain', '')
            const first = sentence('Gil')
            const second = sentence('Gil again')
            // The demo's first save of test.md writes its named fences'
            // files into their bodies (the seed has them empty): the
            // history leaves named fences' bodies out (their files'), so
            // that save is the sentence typed, not thousands of words.
            t.step('two saves of test.md')
            await typeAtEnd(page, first)
            await typeAtEnd(page, second)
            await openHistory(page, { entries: 3 })
            const h = await historyOf(page)
            t.log(JSON.stringify(h.entries.map((e) => [e.name, e.excerpt.slice(0, 40), e.added])))
            t.expect(h.entries[0].excerpt.includes(second.trim().slice(0, 12)), 'the newest entry is the second save')
            // (A save may land mid-sentence: the entry that ends it is the point.)
            const end = first.trim().slice(-6)
            t.expect(h.entries.every((e) => e.added < 10 || !e.excerpt.includes('Gil')), `each save is its words alone, not the fences’ files (${h.entries.map((e) => e.added).join(', ')})`)
            t.step('the first save shown, restored')
            await showEntryWith(t, page, end)
            t.expect((await shownOf(page)).inserted.includes(end), 'its words drawn as put in')
            await t.shot(page, 'entry')
            await pressAct(page, 'Restore this version')
            const text = await markdownOf(page)
            t.expect(text.includes(first.trim()) && !text.includes(second.trim()), 'the note reads as after the first save')
            await waitFor(page, async () => !!(await historyOf(page)).entries[0]?.restores, 5000, 'the restore listed as one')
        },
    },
    {
        name: 'history-1-versions-shown',
        tags: ['history'],
        async run(t) {
            const host = await t.host()
            const first = sentence('Ada')
            const second = sentence('Ada again')
            t.step('two saves')
            await typeAtEnd(host, first)
            await typeAtEnd(host, second)
            t.step('the panel by its key')
            await openHistory(host, { entries: 2 })
            let h = await historyOf(host)
            t.log(JSON.stringify(h.entries.map((e) => [e.name, e.excerpt])))
            t.expect(h.entries[0].excerpt.includes(second.trim().slice(0, 12)), 'the newest entry is the second save')
            t.expect(h.entries.every((e) => e.name === 'You'), 'every entry is this person’s')
            t.eq(await host.evaluate(() => document.activeElement?.closest('.ezco-mde-history-entry')?.dataset.entry ?? null), h.entries[0].id, 'the focus on the newest entry')
            const panel = await host.evaluate(() => {
                const r = document.querySelector('.ezco-mde-history-panel').getBoundingClientRect()
                const note = window.editor.view.dom.getBoundingClientRect()
                return { left: r.left, width: r.width, noteRight: note.right }
            })
            t.expect(panel.width >= 180 && panel.left >= panel.noteRight - 1, `the panel beside the note, not over it (${JSON.stringify(panel)})`)
            await t.shot(host, 'panel')
            t.step('↓ and Enter: the first save shown')
            const entry = await showEntryWith(t, host, first.trim().slice(0, 12))
            const shown = await shownOf(host)
            t.expect(shown.preview && shown.noteHidden, 'the copy in place of the note')
            t.expect(shown.inserted.includes(first.trim()), `its words drawn as put in (${shown.inserted})`)
            t.expect(!shown.inserted.includes(second.trim()), 'the later save not in it')
            t.eq(shown.acts, ['Restore this version', 'Undo this change'], 'its acts')
            await t.shot(host, 'entry-shown')
            t.step('Escape: the note back')
            await host.keyboard.press('Escape')
            await waitFor(host, async () => (await historyOf(host)).shown === null, 3000, 'the entry put away')
            const back = await shownOf(host)
            t.expect(!back.preview && !back.noteHidden, 'the note back, the copy gone')
            h = await historyOf(host)
            t.expect(h.open && h.selected === entry?.id, 'the panel open on that entry')
            t.step('Escape again: the panel closed, the note focused')
            await host.keyboard.press('Escape')
            await waitFor(host, async () => !(await historyOf(host)).open, 3000, 'the panel closed')
            await waitFor(host, () => host.evaluate(() => window.editor.view.hasFocus()), 3000, 'the note focused')
            t.expect((await markdownOf(host)).includes(second.trim()), 'the note as it was')
        },
    },
    {
        name: 'history-2-restore',
        tags: ['history'],
        async run(t) {
            const host = await t.host()
            const first = sentence('Bea')
            const second = sentence('Bea later')
            t.step('two saves')
            await typeAtEnd(host, first)
            await typeAtEnd(host, second)
            await openHistory(host, { entries: 2 })
            const before = (await historyOf(host)).entries.map((e) => e.id)
            t.step('the first save shown, restored')
            await showEntryWith(t, host, first.trim().slice(0, 12))
            await pressAct(host, 'Restore this version')
            const text = await markdownOf(host)
            t.expect(text.includes(first.trim()) && !text.includes(second.trim()), 'the note reads as after the first save')
            await waitFor(host, async () => (await historyOf(host)).entries.length > before.length, 5000, 'the restore listed')
            const h = await historyOf(host)
            t.expect(before.every((id) => h.entries.some((e) => e.id === id)), 'every earlier entry still there: the log only grew')
            t.expect(!!h.entries[0].restores, 'the newest entry is the restore, said so')
            t.expect((h.message ?? '').startsWith('Restored the text after'), `said (${h.message})`)
            const quote = await host.evaluate(() => document.querySelector('.ezco-mde-history-entry .ezco-mde-history-what')?.textContent ?? '')
            t.expect(quote.startsWith('Restored the text after'), `the row says it (${quote})`)
            await t.shot(host, 'restored')
            t.step('the restore saved as a version')
            await idle(host)
            const saved = await host.evaluate(async () => {
                const log = window.editor.storage.persistence.options.versions
                const [head] = await log.history('sharing.md')
                return new TextDecoder().decode(await log.read(head))
            })
            t.expect(saved.includes(first.trim()) && !saved.includes(second.trim()), 'the file’s newest version is the restored text')
        },
    },
    {
        name: 'history-3-undo-one',
        tags: ['history'],
        async run(t) {
            const host = await t.host()
            const first = sentence('Cy')
            const second = sentence('Cy later')
            t.step('a sentence at the end, then a word in the first paragraph')
            await typeAtEnd(host, first)
            const top = host.locator('.ezco-mde-body-host > .ezco-mde-body p').filter({ hasText: /\S/ }).first()
            await typeAt(host, top, second)
            await idle(host)
            await openHistory(host, { entries: 2 })
            t.step('the first change undone')
            await showEntryWith(t, host, first.trim().slice(0, 12))
            await pressAct(host, 'Undo this change')
            const text = await markdownOf(host)
            t.expect(!text.includes(first.trim()), 'its words gone')
            t.expect(text.includes(second.trim()), 'the later words kept')
            const h = await historyOf(host)
            t.expect((h.message ?? '').startsWith('Undone:'), `said (${h.message})`)
            await t.shot(host, 'undone')
        },
    },
    {
        name: 'history-4-undo-touched',
        tags: ['history'],
        async run(t) {
            const host = await t.host()
            const word = `zeb${Math.random().toString(36).slice(2, 6)}`
            t.step('a word, then a later change rewriting it')
            await typeAtEnd(host, ` ${word}`)
            // The later change: the word taken out by Backspace and another typed.
            for (let i = 0; i < word.length; i++) await host.keyboard.press('Backspace')
            await typeKeys(host, 'quux')
            await drawn(host)
            await idle(host)
            await openHistory(host, { entries: 2 })
            t.step('the first change: refused')
            const before = await markdownOf(host)
            await showEntryWith(t, host, word)
            await pressAct(host, 'Undo this change')
            let h = await historyOf(host)
            t.expect((h.message ?? '').startsWith('Not undone') && (h.message ?? '').includes(word) && (h.message ?? '').includes('changed since by you'), `refused, naming the word and who changed it (${h.message})`)
            t.eq(await markdownOf(host), before, 'the note unchanged')
            t.eq(h.writes, 0, 'nothing written')
            const said = await host.evaluate(() => document.querySelector('.ezco-mde-history-entry.is-shown .ezco-mde-history-note.is-said')?.textContent ?? '')
            t.expect(said.startsWith('Not undone'), `the refusal under the entry (${said})`)
            await t.shot(host, 'refused')
            await host.keyboard.press('Escape')
            await host.keyboard.press('Escape')
            t.step('an entry of two parts, one touched since')
            const a = `yak${Math.random().toString(36).slice(2, 6)}`
            const b = `elk${Math.random().toString(36).slice(2, 6)}`
            // One save holding two parts: a word at the end of the first
            // paragraph and one at the end of the last (typed before the
            // save's pause: the editor idle only after both).
            const top = host.locator('.ezco-mde-body-host > .ezco-mde-body p').filter({ hasText: /\S/ }).first()
            await typeAt(host, top, ` ${a}`)
            await typeAt(host, lastParagraph(host), ` ${b}`)
            await idle(host)
            // Later: the second word rewritten.
            for (let i = 0; i < b.length; i++) await host.keyboard.press('Backspace')
            await typeKeys(host, 'moose')
            await drawn(host)
            await idle(host)
            await openHistory(host, { entries: 3 })
            h = await historyOf(host)
            const both = h.entries.find((e) => e.excerpt.includes(a) && e.excerpt.includes(b))
            t.expect(!!both, `one entry holds both words (${h.entries.map((e) => e.excerpt).join(' | ')})`)
            if (!both) return
            await showEntryWith(t, host, a)
            await pressAct(host, 'Undo this change')
            h = await historyOf(host)
            const text = await markdownOf(host)
            t.expect(!text.includes(a), 'the untouched part undone')
            t.expect(text.includes('moose'), 'the later word kept')
            t.expect((h.message ?? '').startsWith('Undone in part') && (h.message ?? '').includes(b), `the touched part named (${h.message})`)
            await t.shot(host, 'partial')
        },
    },
    {
        name: 'history-5-live-two-people',
        tags: ['history', 'live'],
        async run(t) {
            const { host, peer } = await sharedPair(t, 'edit')
            const hostWords = sentence('Host')
            const peerWords = sentence('Peer')
            t.step('the host types, then the peer')
            await typeAtEnd(host, hostWords)
            await t.settled([host, peer])
            await typeAtEnd(peer, peerWords)
            await t.settled([host, peer])
            t.step('both panels name both writers')
            await openHistory(host, { entries: 2 })
            await openHistory(peer, { entries: 2 })
            for (const [side, page] of [['host', host], ['peer', peer]]) {
                const h = await historyOf(page)
                t.log(side, JSON.stringify(h.entries.map((e) => [e.name, e.source, e.excerpt])))
                const hostEntry = h.entries.find((e) => e.excerpt.includes(hostWords.trim().slice(0, 12)))
                const peerEntry = h.entries.find((e) => e.excerpt.includes(peerWords.trim().slice(0, 12)))
                t.expect(!!hostEntry && !!peerEntry, `${side}: an entry for each writer`)
                t.expect(hostEntry?.source === 'live' && peerEntry?.source === 'live', `${side}: live changes`)
                t.expect(!!hostEntry && !!peerEntry && hostEntry.name !== peerEntry.name, `${side}: named apart (${hostEntry?.name}, ${peerEntry?.name})`)
                t.expect((side === 'host' ? hostEntry : peerEntry)?.name === 'You', `${side}: its own entry is “You”`)
            }
            t.step('the peer’s entry shown on the host’s side')
            await showEntryWith(t, host, peerWords.trim().slice(0, 12))
            const shown = await shownOf(host)
            t.expect(shown.inserted.includes(peerWords.trim()), `drawn as put in (${shown.inserted})`)
            await t.shots('peer-entry-on-host')
            await host.keyboard.press('Escape')
            t.step('the peer restores the point before its own words')
            await showEntryWith(t, peer, hostWords.trim().slice(0, 12))
            await pressAct(peer, 'Restore this version')
            await t.settled([host, peer])
            for (const [side, page] of [['host', host], ['peer', peer]]) {
                const text = await markdownOf(page)
                t.expect(text.includes(hostWords.trim()) && !text.includes(peerWords.trim()), `${side}: the note reads as after the host’s words`)
            }
            await waitFor(host, async () => (await historyOf(host)).entries.some((e) => e.restores), 5000, 'the host to list the restore')
            const hostSide = await historyOf(host)
            t.expect(hostSide.entries[0].restores && hostSide.entries[0].name !== 'You', `the host lists the peer’s restore, by the peer (${hostSide.entries[0].name})`)
            await t.shots('restored')
        },
    },
    {
        name: 'history-5b-live-undo-one',
        tags: ['history', 'live'],
        async run(t) {
            const { host, peer } = await sharedPair(t, 'edit')
            const hostWords = sentence('Host')
            const peerWords = sentence('Peer')
            const laterWords = sentence('Host later')
            t.step('the host types, the peer, then the host again in the first paragraph')
            await typeAtEnd(host, hostWords)
            await t.settled([host, peer])
            await typeAtEnd(peer, peerWords)
            await t.settled([host, peer])
            await typeAt(host, host.locator('.ezco-mde-body-host > .ezco-mde-body p').filter({ hasText: /\S/ }).first(), laterWords)
            await idle(host)
            await t.settled([host, peer])
            t.step('the host’s panel open while the peer types on: its rows patched, none taken out')
            await openHistory(host, { entries: 3 })
            await host.evaluate(() => window.editor.storage.testing.watchChrome())
            await host.evaluate(() => window.editor.storage.testing.chromeMutations(true))
            // Elsewhere than right against its first words (an undo leaves a
            // change a later one was written against: history.ts).
            const more = ' and more from the peer'
            await typeAt(peer, peer.locator('.ezco-mde-body-host > .ezco-mde-body p').filter({ hasText: /\S/ }).first(), more)
            await idle(peer)
            await t.settled([host, peer])
            await waitFor(host, async () => {
                const h = await historyOf(host)
                return !h.busy && h.entries.some((e) => e.excerpt.includes('more from the peer'))
            }, 5000, 'the host’s panel to show the peer’s words')
            const changed = (await host.evaluate(() => window.editor.storage.testing.chromeMutations(true))).history
            t.log(JSON.stringify(changed))
            t.eq(changed?.removed ?? -1, 0, 'no row taken out of the panel (nothing flashes)')
            t.step('the host undoes the peer’s change alone')
            await showEntryWith(t, host, peerWords.trim().slice(0, 12))
            await pressAct(host, 'Undo this change')
            await t.settled([host, peer])
            for (const [side, page] of [['host', host], ['peer', peer]]) {
                const text = await markdownOf(page)
                t.expect(!text.includes(peerWords.trim()), `${side}: the peer’s words gone`)
                t.expect(text.includes(more.trim()), `${side}: the peer’s later words, a change of their own, kept`)
                t.expect(text.includes(hostWords.trim()) && text.includes(laterWords.trim()), `${side}: the host’s words, before and after, kept`)
            }
            t.expect(((await historyOf(host)).message ?? '').startsWith('Undone:'), 'said')
            await t.shots('undone')
        },
    },
    {
        name: 'history-6-reader-may-not-restore',
        tags: ['history', 'live'],
        async run(t) {
            const host = await t.host()
            const words = sentence('Host')
            await typeAtEnd(host, words)
            const { peer } = await sharedPair(t, 'read')
            await t.settled([host, peer])
            t.step('the reader opens the history')
            await openHistory(peer, { entries: 1 })
            const h = await historyOf(peer)
            t.expect(!!h.refusal, `the reader may not restore (${h.refusal})`)
            // The share holds the note as shared, not its past: the host's
            // versions before the share (its typing) are not the reader's.
            t.log(JSON.stringify(h.entries.map((e) => [e.name, e.excerpt.slice(0, 30)])))
            t.expect(h.entries.filter((e) => e.source === 'version').length <= 1, 'no entry of the host’s work before the share: one version at most, the note as shared')
            const hostEntries = (await (async () => {
                await openHistory(host, { entries: 2 })
                return (await historyOf(host)).entries
            })())
            t.expect(hostEntries.some((e) => e.source === 'version' && e.excerpt.includes(words.trim().slice(0, 12))), 'the host’s own panel has that work')
            await host.keyboard.press('Escape')
            t.step('an entry shown: no Restore, no Undo')
            const entry = h.entries[0]
            await peer.keyboard.press('Enter')
            await waitFor(peer, async () => (await historyOf(peer)).shown === entry.id, 5000, 'the entry shown')
            const shown = await shownOf(peer)
            t.expect(shown.preview, 'the entry drawn for the reader too')
            t.eq(shown.acts, [], 'no acts')
            t.expect((shown.note ?? '').startsWith('Read only'), `the refusal said (${shown.note})`)
            await t.shots('reader')
            t.step('Enter on the shown entry writes nothing')
            const before = await markdownOf(host)
            await peer.keyboard.press('Enter')
            await t.settled([host, peer])
            t.eq(await markdownOf(host), before, 'the host’s note unchanged')
            t.eq((await historyOf(peer)).writes, 0, 'nothing written by the reader')
        },
    },
    {
        name: 'history-6b-commenter-may-not-restore',
        tags: ['history', 'live'],
        async run(t) {
            const { host, peer } = await sharedPair(t, 'comment')
            await typeAtEnd(host, sentence('Host'))
            await t.settled([host, peer])
            t.step('the commenter opens the history')
            await openHistory(peer, { entries: 1 })
            const h = await historyOf(peer)
            t.expect((h.refusal ?? '').startsWith('Commenting only'), `the commenter may not restore (${h.refusal})`)
            await peer.keyboard.press('Enter')
            await waitFor(peer, async () => (await historyOf(peer)).shown !== null, 5000, 'an entry shown')
            const shown = await shownOf(peer)
            t.expect(shown.preview, 'the entry drawn for the commenter')
            t.eq(shown.acts, [], 'no Restore, no Undo')
            t.expect((shown.note ?? '').startsWith('Commenting only'), `the refusal said (${shown.note})`)
            await t.shots('commenter')
            const before = await markdownOf(host)
            await peer.keyboard.press('Enter')
            await t.settled([host, peer])
            t.eq(await markdownOf(host), before, 'the host’s note unchanged')
            t.eq((await historyOf(peer)).writes, 0, 'nothing written by the commenter')
        },
    },
    {
        name: 'history-7-one-panel-at-a-time',
        tags: ['history', 'comments'],
        async run(t) {
            const host = await t.host()
            const commentsShown = () => host.evaluate(() => {
                const margin = window.editor.storage.commentMargin
                return !!margin && !margin.floating()
            })
            await typeAtEnd(host, sentence('Eve'))
            t.step('the comments panel out')
            await host.keyboard.press('Control+Shift+KeyM')
            await waitFor(host, commentsShown, 5000, 'the comments panel shown')
            t.step('the history: the comments panel goes')
            await openHistory(host)
            await waitFor(host, async () => !(await commentsShown()), 5000, 'the comments panel put away')
            t.expect((await historyOf(host)).open, 'the history open')
            await t.shot(host, 'history-not-comments')
            t.step('Escape twice: the history closed, the comments panel back')
            await host.keyboard.press('Escape')
            await waitFor(host, async () => !(await historyOf(host)).open, 5000, 'the history closed')
            await waitFor(host, commentsShown, 5000, 'the comments panel back')
            t.step('the history again, then ⌘⇧M: the comments back, the history gone')
            await openHistory(host)
            await waitFor(host, async () => !(await commentsShown()), 5000, 'the comments panel put away again')
            await clickOn(host, lastParagraph(host))
            await selectionRead(host)
            await host.keyboard.press('Control+Shift+KeyM')
            await waitFor(host, commentsShown, 5000, 'the comments panel shown again')
            await waitFor(host, async () => !(await historyOf(host)).open, 5000, 'the history closed')
            await host.keyboard.press('Control+Shift+KeyM')
        },
    },
    {
        // Critic: undoing one change whose other half a later change
        // touched must not break the note's structure. The change wraps a
        // paragraph in a fence (``` typed at its start: an opening and a
        // closing line, two parts of one change); a later change gives the
        // fence a language (inside the opening line). "Undo this change"
        // left the opening line (touched) and took out the closing one:
        // the fence then runs to the end of the note, swallowing the
        // paragraph after it.
        name: 'history-critic-partial-undo-keeps-fences-closed',
        tags: ['history'],
        async run(t) {
            const host = await t.host()
            await host.evaluate(() => window.editor.storage.persistence.options.fs.writeFile('probe.md', '# Probe\n\nIntro words here.\n\nhello world\n\nOutro words here.\n'))
            await openFile(host, 'probe.md')
            await fileOpen(host, 'probe.md')
            t.step('the paragraph made a fence by typing ``` at its start')
            const para = host.locator('.ezco-mde-body-host > .ezco-mde-body p').filter({ hasText: 'hello world' })
            await clickOn(host, para)
            await selectionRead(host)
            await host.keyboard.press('Home')
            await selectionRead(host)
            await typeKeys(host, '```')
            await waitFor(host, async () => /```\s*\nhello world\n```/.test(await markdownOf(host)), 5000, 'the paragraph a fence')
            await idle(host)
            t.log(JSON.stringify(await markdownOf(host)))
            t.step('later: the fence given a language (the note pasted over with it, ⌘A ⌘V)')
            const text = (await markdownOf(host)).replace(/```\s*\nhello world/, '```python\nhello world')
            await clickOn(host, host.locator('.ezco-mde-body-host > .ezco-mde-body p').filter({ hasText: 'Intro words' }))
            await selectionRead(host)
            await host.keyboard.press('Control+KeyA')
            await pasteIntoNote(host, text)
            await waitFor(host, async () => (await markdownOf(host)).includes('```python\nhello world'), 5000, 'the language in the fence')
            await idle(host)
            t.log(JSON.stringify(await markdownOf(host)))
            await openHistory(host, { entries: 3 })
            const h = await historyOf(host)
            t.log(JSON.stringify(h.entries.map((e) => [e.excerpt, e.added, e.removed])))
            t.step('the fence’s change undone')
            const index = h.entries.findIndex((e) => e.excerpt.includes('```') && !e.excerpt.includes('python'))
            t.expect(index >= 0, 'an entry for the fence')
            for (let i = 0; i < index; i++) await host.keyboard.press('ArrowDown')
            await host.keyboard.press('Enter')
            await waitFor(host, async () => (await historyOf(host)).shown === h.entries[index].id, 5000, 'the entry shown')
            await pressAct(host, 'Undo this change')
            const after = await markdownOf(host)
            t.log(JSON.stringify(after), (await historyOf(host)).message)
            const outro = await host.evaluate(() => [...document.querySelectorAll('.ezco-mde-body-host > .ezco-mde-body > p')].some((p) => p.textContent.includes('Outro words here.')))
            t.expect(outro, 'the paragraph after the fence is still a paragraph (not swallowed by an unclosed fence)')
            t.eq((after.match(/^```/gm) ?? []).length % 2, 0, 'every fence closed')
        },
    },
    {
        // Critic: restoring the plain demo's note to "Created the note"
        // (test.md as seeded: its named fences' bodies empty, the files
        // they name read into them on load) wrote those empty bodies into
        // the files: src/App.tsx went from 45,851 bytes to none. A restore
        // (or an undo) of the note must not empty or rewind the files its
        // named fences show. The log only grows on disk meanwhile (checked
        // too).
        name: 'history-critic-restore-keeps-named-files',
        tags: ['history'],
        async run(t) {
            const page = await t.side('plain', '')
            const readApp = () => page.evaluate(async () => String(await window.editor.storage.persistence.options.fs.readFile('src/App.tsx')).length)
            const app = await readApp()
            await typeAtEnd(page, ' Warm.')
            await typeAtEnd(page, sentence('Gil'))
            await openHistory(page, { entries: 3 })
            const ids = await page.evaluate(async () => (await window.editor.storage.historyPanel.log.versions('test.md')).map((v) => v.id))
            const h = await historyOf(page)
            t.log(JSON.stringify(h.entries.map((e) => [e.excerpt.slice(0, 30), e.added, e.removed])))
            for (let i = 0; i < h.entries.length - 1; i++) await page.keyboard.press('ArrowDown')
            await page.keyboard.press('Enter')
            await waitFor(page, async () => (await historyOf(page)).shown === h.entries[h.entries.length - 1].id, 5000, 'the oldest shown')
            await drawn(page)
            await pressAct(page, 'Restore this version')
            await idle(page)
            const ids2 = await page.evaluate(async () => (await window.editor.storage.historyPanel.log.versions('test.md')).map((v) => v.id))
            t.log('versions', ids.length, ids2.length, (await historyOf(page)).message)
            t.expect(ids.every((id) => ids2.includes(id)) && ids2.length > ids.length, 'the log only grew on disk')
            const app2 = await readApp()
            t.log('App.tsx', app, app2)
            t.eq(app2, app, 'src/App.tsx untouched by restoring the note')
        },
    },
    ...[1400, 1000].map((width) => ({
        name: `history-8-shots-${width}`,
        tags: ['history', 'shots'],
        async run(t) {
            const host = await t.host()
            await host.setViewportSize({ width, height: 860 })
            const first = sentence('Fay')
            await typeAtEnd(host, first)
            const top = host.locator('.ezco-mde-body-host > .ezco-mde-body p').filter({ hasText: /\S/ }).first()
            await typeAt(host, top, ' and a word here')
            await idle(host)
            await openHistory(host, { entries: 2 })
            const geometry = await host.evaluate(() => {
                const r = document.querySelector('.ezco-mde-history-panel').getBoundingClientRect()
                const note = window.editor.view.dom.getBoundingClientRect()
                return { panelLeft: r.left, panelRight: r.right, noteLeft: note.left, noteRight: note.right, window: window.innerWidth }
            })
            t.log(JSON.stringify(geometry))
            t.expect(geometry.panelLeft >= geometry.noteRight - 1 && geometry.panelRight <= geometry.window, `beside the note, inside the window (${JSON.stringify(geometry)})`)
            t.expect(geometry.noteRight - geometry.noteLeft >= 250, 'the note keeps a column')
            await t.shot(host, `panel-${width}`)
            await showEntryWith(t, host, first.trim().slice(0, 12))
            await t.shot(host, `entry-${width}`)
        },
    })),
    ...acceptance,
]
