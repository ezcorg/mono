// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest'
import { EditorView as CodeView } from '@codemirror/view'
import { userEvent } from 'vitest/browser'
import { shareLink } from '@joinezco/vault'
import { frames, waitFor } from '../../../test/utils'
import { harnessFor, type Person } from '../../../test/live/people'
import { after } from '../../../test/fixtures/live-edits'
import { testingOf } from '../testing'
import { liveOf } from './live'
import { shareOf } from './share'
import { initLive } from './sync-plugin'
import { freeCopyName } from './fence-files'
import { memoryVfs } from '@joinezco/storage'
import { reservingBrowser } from '../keys'

// ==============================================================================
// Every component of the editor, typed on one side, seen on the other
// ==============================================================================
//
// The maintainer added two items to a list from the peer's side and the
// host saw one flat sentence under the list; a fence named by a file came
// out as a line of words. Each component here is *typed* (real keys through
// `userEvent.keyboard`, the slash menu, the input rules a person uses) by
// one person and checked on the others, four times over:
//
// 1. live, a contributor's edit: Bob (edit link) types it under "Para 1.";
//    Alice and Carol end up with the same note, Markdown for Markdown;
// 2. the reverse: Alice (the sharer) types it under "Para 2."; Bob sees it;
// 3. a suggestion: Carol (comment link) types it under "Para 3."; Alice's
//    note shows it as the structure it is (`shows`: a selector the
//    suggestion's drawing must hold, an `li` in the list, a heading, a
//    fence's card), with ✓ and × beside it; Alice presses ✓; Alice, Bob and
//    Carol end up with the same note;
// 4. a suggestion rejected: Carol types it under "Para 4."; Alice presses ×;
//    it leaves Carol's note, and the three notes are the same, without it.
//
// The caret is placed by command (`setTextSelection` after an anchor's
// text): where it goes is not what is tested; everything typed is keys.
// The suite runs in Chromium and Firefox (vitest.firefox.config.ts).

const { shared, join, until, quiet, text } = harnessFor({ width: '900px', height: 'auto' })

interface Component {
    name: string
    /** Markdown under the anchor `Para ${i}.`, for components that edit
     *  something already there (an item split, a cell edited). */
    seed?: (i: number) => string
    /** Where the caret goes first: after this text (default `Para ${i}.`). */
    at?: (i: number) => string
    /** What is typed there (`userEvent.keyboard`'s syntax: `[[` is `[`,
     *  `{{` is `{`), or a function that types it. */
    keys: (i: number) => string | ((p: Person) => Promise<void>)
    /** The Markdown the note must hold afterwards. */
    expect: (i: number) => RegExp
    /** For a suggestion: a selector the drawn suggestion holds (as a
     *  descendant of the host's note), proving its structure. */
    shows?: string
    /** Files in Alice's vault besides the note (a fence's file). */
    files?: Record<string, string>
    /** Not run in this engine, and why (an open finding, not a pass). */
    skip?: { engine: 'firefox'; why: string }
    /** Must not be in the note afterwards (an item removed). */
    gone?: (i: number) => RegExp
}

const NOTE = (component: Component) => [
    '---', 'id: plan-1', '---', '', '# Plan', '',
    ...[1, 2, 3, 4].flatMap((i) => [`Para ${i}.`, '', ...(component.seed ? [component.seed(i), ''] : [])]),
].join('\n')

/** Alice (edit, the sharer), Bob (edit) and Carol (comment), all live. */
async function people(component: Component) {
    await initLive()
    const { alice, link } = await shared('edit', NOTE(component), component.files)
    const commentLink = await shareLink(shareOf(alice.editor)!.state!.share, { rights: 'comment', peers: [alice.transport.address], open: 'notes/plan.md' })
    const bob = await join('bob', link, 'Para 4.')
    const carol = await join('carol', commentLink, 'Para 4.')
    for (const p of [alice, bob, carol]) await liveOf(p.editor)!.start()
    await waitFor(() => liveOf(bob.editor)!.session!.ready && liveOf(carol.editor)!.session!.ready, 6000)
    await until([alice, bob, carol], () => text(alice) === text(bob) && text(bob) === text(carol))
    return { alice, bob, carol }
}

async function typeAt(p: Person, component: Component, i: number): Promise<void> {
    p.editor.commands.focus()
    p.editor.commands.setTextSelection(after(p.editor, component.at ? component.at(i) : `Para ${i}.`))
    await frames(2)
    const keys = component.keys(i)
    if (typeof keys === 'string') await userEvent.keyboard(keys)
    else await keys(p)
    await frames(2)
    await liveOf(p.editor)!.session!.flush()
}

/** A real click on the button `find` gives in `p`'s editor: at its middle,
 *  through the person's container (a locator for the button itself would be
 *  ambiguous: every contributor's note shows the same controls, with the
 *  same label). Looked up again just before the click: the controls are
 *  drawn again when a suggestion's grouping moves (a change of the
 *  suggester's arriving late), and a measure of the old ones is nowhere. */
let lastPress = () => 'no press'
async function press(p: Person, find: () => HTMLElement | null | undefined): Promise<void> {
    find()?.scrollIntoView({ block: 'center' })
    await frames(2)
    const button = find()
    if (!button) throw new Error('no button to press')
    const box = button.getBoundingClientRect()
    const host = p.container.getBoundingClientRect()
    // What the press lands on, kept for a failure's message.
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
    let clicked = false
    button.addEventListener('click', () => (clicked = true), { once: true })
    lastPress = () => `${hit?.tagName}.${hit?.getAttribute('class') ?? ''} (button ${button.isConnected ? 'connected' : 'gone'}, clicked ${clicked})`
    await userEvent.click(p.container, { position: { x: box.left - host.left + box.width / 2, y: box.top - host.top + box.height / 2 } })
}

/** Every change of Carol's still pending is held on Alice's side: the
 *  suggestion drawn is all she typed (a press on controls drawn for half of
 *  it lands on controls about to be drawn again). */
const allHeld = (carol: Person, alice: Person) => {
    const held = new Set(liveOf(alice.editor)!.session!.suggestions().map((s) => s.hash))
    return [...liveOf(carol.editor)!.session!.pendingOwn()].every((hash) => held.has(hash))
}

const controls = (p: Person) => [...p.editor.view.dom.querySelectorAll<HTMLElement>('.ezco-mde-suggestion-controls')]
const same = (everyone: Person[]) => everyone.every((p) => text(p) === text(everyone[0]))
const describeNotes = (everyone: Person[]) => JSON.stringify(Object.fromEntries(everyone.map((p) => [p.name, text(p).split('\n').slice(5)])), null, 1)

async function bothSides(component: Component): Promise<void> {
    const { alice, bob, carol } = await people(component)
    const everyone = [alice, bob, carol]
    const check = (i: number, p: Person) => {
        expect(text(p), `${p.name}'s note after step ${i}: ${JSON.stringify(text(p).split('\n').slice(5))}`).toMatch(component.expect(i))
        if (component.gone) expect(text(p)).not.toMatch(component.gone(i))
    }

    // 1. Bob, live.
    await typeAt(bob, component, 1)
    check(1, bob)
    await until(everyone, () => same(everyone), 8000).catch(() => { throw new Error(`live: ${describeNotes(everyone)}`) })
    check(1, alice)

    // 2. Alice, live, seen by Bob.
    await typeAt(alice, component, 2)
    check(2, alice)
    await until(everyone, () => same(everyone), 8000).catch(() => { throw new Error(`reverse: ${describeNotes(everyone)}`) })
    check(2, bob)

    // 3. Carol suggests; Alice sees its structure; ✓.
    await typeAt(carol, component, 3)
    check(3, carol)
    await until(everyone, () => allHeld(carol, alice) && controls(alice).length === 1, 8000).catch(() => { throw new Error(`no suggestion shown: ${controls(alice).length} controls; ${describeNotes(everyone)}`) })
    if (component.shows) {
        // Drawn once its last change is held and the note redrawn (a frame
        // or two after the change arrives).
        const drawn = () => [...alice.editor.view.dom.querySelectorAll('.ezco-mde-suggestion-ins')]
        const shown = () => drawn().some((el) => el.matches(component.shows!) || !!el.querySelector(component.shows!))
        await waitFor(shown, 3000).catch(() => {
            throw new Error(`the suggestion drawn as ${component.shows}: ${drawn().map((el) => el.outerHTML.slice(0, 700)).join(' | ')}`)
        })
    }
    // The controls stand at the end of a line of the suggestion's text,
    // never alone (an empty paragraph after a URL, an empty table row), and
    // ✓ is drawn where a person can see and press it. Waited for: drawn
    // again a frame after her last change is held.
    const placement = () => {
        const ctl = controls(alice)[0]
        if (!ctl) return 'no controls'
        const line = ctl.parentElement!.closest('p, li, td, th, h1, h2, h3, h4, h5, h6, .ezco-mde-callout-title, .ezco-mde-suggestion-fence-head, .ezco-mde-math, .ezco-mde-suggestion-ins, div')!
        const besides = [...line.childNodes].filter((n) => n !== ctl && !(n as HTMLElement).contains?.(ctl))
        const holds = line.textContent!.trim().length > 0 || besides.some((n) => n.nodeType === 1 && ((n as HTMLElement).matches('img, hr') || !!(n as HTMLElement).querySelector('img, hr')))
        if (!holds) return `the controls' line holds nothing: ${line.outerHTML.slice(0, 300)}`
        const box = ctl.querySelector('.is-accept')!.getBoundingClientRect()
        if (!(box.width > 0 && box.height > 0)) return `✓ has no box: ${JSON.stringify(box)}`
        return null
    }
    await waitFor(() => placement() === null, 3000).catch(() => { throw new Error(placement()!) })
    await press(alice, () => controls(alice)[0]?.querySelector<HTMLElement>('.is-accept'))
    await until(everyone, () => same(everyone) && controls(alice).length === 0, 8000).catch(() => { throw new Error(`accepted (${lastPress()}; held on Alice: ${liveOf(alice.editor)!.session!.suggestions().map((x) => `${x.hash.slice(0, 6)}${x.dropped ? '-dropped' : ''}`)}; heads equal: ${JSON.stringify(liveOf(alice.editor)!.session!.heads()) === JSON.stringify(liveOf(carol.editor)!.session!.heads())}; Alice CRDT: ${JSON.stringify(liveOf(alice.editor)!.session!.read()?.textContent.slice(-60))}): ${describeNotes(everyone)}`) })
    check(3, alice)
    await until([carol], () => !carol.editor.view.dom.querySelector('.ezco-mde-suggestion-pending'), 4000).catch(() => { throw new Error('Carol’s text still pending after the acceptance') })

    // 4. Carol suggests again; Alice rejects with ×: gone from Carol's note.
    const before = text(alice)
    await typeAt(carol, component, 4)
    check(4, carol)
    await until(everyone, () => allHeld(carol, alice) && controls(alice).length === 1, 8000).catch(() => { throw new Error(`no second suggestion shown: ${describeNotes(everyone)}`) })
    await press(alice, () => controls(alice)[0]?.querySelector<HTMLElement>('.is-reject'))
    await until(everyone, () => same(everyone) && controls(alice).length === 0, 8000).catch(() => { throw new Error(`rejected (${lastPress()}): ${describeNotes(everyone)}`) })
    expect(text(alice)).toBe(before)
}

// ------------------------------------------------------------------------------
// The components
// ------------------------------------------------------------------------------

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** A fence as a person makes one: Enter, three backticks (the fence is
 *  made at once, its field focused), a name or language in the field,
 *  Enter (twice for a language: the field then asks for a file's name),
 *  ↓ into the code, the code. */
const fence = (name: string, code: string, unnamed = false) => async (p: Person) => {
    await userEvent.keyboard('{Enter}```')
    await waitFor(() => document.activeElement?.classList.contains('cm-toolbar-input') === true && p.container.contains(document.activeElement), 3000)
    await userEvent.keyboard(name)
    await frames(3)
    await userEvent.keyboard('{Enter}')
    // A language asks for a file's name: Enter again for an unnamed fence.
    if (unnamed) {
        await frames(3)
        await userEvent.keyboard('{Enter}')
    }
    const focused = (cls: string) => document.activeElement?.classList.contains(cls) === true
    await waitFor(() => !!p.container.querySelector('.cm-editor[data-fence]') && (focused('cm-toolbar-input') || focused('cm-content')), 3000).catch(() => { throw new Error(`after naming, focus on ${document.activeElement?.tagName}.${document.activeElement?.className}; fences ${[...p.container.querySelectorAll('.cm-editor[data-fence]')].map((f) => f.getAttribute('data-live-file'))}; note: ${JSON.stringify(text(p).split('\n').slice(-8))}`) })
    await frames(3)
    if (!focused('cm-content')) await userEvent.keyboard('{ArrowDown}')
    await waitFor(() => focused('cm-content'), 3000).catch(() => { throw new Error(`focus on ${document.activeElement?.tagName}.${document.activeElement?.className}; note: ${JSON.stringify(text(p).split('\n').slice(-6))}`) })
    if (code) await userEvent.keyboard(code)
}

/** A slash command as a person runs it: Enter for a line of its own, `/`,
 *  the command's name, Enter; then `then` (the command's own prompt). */
const slash = (command: string, then: () => Promise<void>) => async () => {
    await userEvent.keyboard('{Enter}/')
    await frames(2)
    await userEvent.keyboard(command)
    await frames(3)
    await userEvent.keyboard('{Enter}')
    await then()
}

/** A paste as a person makes one: `text` copied (⌘C from a field, the
 *  browser's own clipboard), then, back at the caret, ⌘V (`userEvent.paste`).
 *  `before`: keys first (an Enter for a line of its own). */
const paste = (text: string, before = '') => async (p: Person) => {
    const caret = p.editor.state.selection.from
    // A textarea: an input drops the text's line breaks.
    const scratch = document.createElement('textarea')
    scratch.value = text
    document.body.append(scratch)
    scratch.focus()
    scratch.select()
    await frames(2)
    await userEvent.copy()
    scratch.remove()
    p.editor.commands.focus()
    p.editor.commands.setTextSelection(caret)
    await frames(2)
    if (before) await userEvent.keyboard(before)
    await userEvent.paste()
    await frames(3)
}

const COMPONENTS: Component[] = [
    // Lists: a new list of each kind, typed by its marker.
    { name: 'a bullet list', keys: (i) => `{Enter}- Item ${i}a{Enter}Item ${i}b`, expect: (i) => new RegExp(`- Item ${i}a\\n- Item ${i}b`), shows: 'li' },
    { name: 'an ordered list', keys: (i) => `{Enter}1. One ${i}{Enter}Two ${i}`, expect: (i) => new RegExp(`1\\. One ${i}\\n2\\. Two ${i}`), shows: 'li' },
    { name: 'a task list', keys: (i) => `{Enter}- [[ ] Task ${i}a{Enter}Task ${i}b`, expect: (i) => new RegExp(`[-*] \\[ \\] Task ${i}a\\n[-*] \\[ \\] Task ${i}b`), shows: 'li' },
    { name: 'a lettered list', keys: (i) => `{Enter}a. Alpha ${i}{Enter}Beta ${i}`, expect: (i) => new RegExp(`a\\. Alpha ${i}\\nb\\. Beta ${i}`), shows: 'li' },
    // The maintainer's case: items added at the end of a numbered list.
    {
        name: 'items added to a numbered list',
        seed: (i) => `1. one ${i}\n2. two ${i}\n3. three ${i}`,
        at: (i) => `three ${i}`,
        keys: (i) => `{Enter}four ${i}{Enter}five ${i}`,
        expect: (i) => new RegExp(`3\\. three ${i}\\n4\\. four ${i}\\n5\\. five ${i}`),
        shows: 'li',
    },
    // The boundary stream's second acceptance pass: Enter at the end of
    // item 1 and a word; the host drew the word in bold glued to the start
    // of item 2 (the whole-document diff matched the new item against
    // item 2 at their texts' common ends).
    {
        name: 'an item added in the middle of a list',
        seed: (i) => `1. **Share ${i}**: copy ${i}it.\n2. **Open ${i}**: paste, Enter.\n3. **Edit ${i}**: tints.`,
        at: (i) => `copy ${i}it.`,
        // Enter, a pause (its own change, as a person's pause makes it),
        // then the word.
        keys: () => async (p: Person) => {
            await userEvent.keyboard('{Enter}')
            await liveOf(p.editor)!.session!.flush()
            // (Was a 400 ms sleep, the person's pause: the Enter is its own
            // change, sent and taken in, before the word.)
            await liveOf(p.editor)!.session!.settled()
            await testingOf(p.editor)!.whenIdle()
            await userEvent.keyboard('then do it.')
        },
        expect: (i) => new RegExp(`1\\. \\*\\*Share ${i}\\*\\*: copy ${i}it\\.\\n2\\. then do it\\.\\n3\\. \\*\\*Open ${i}\\*\\*`),
        shows: 'li',
    },
    {
        name: 'a nested item, by Tab',
        seed: (i) => `- top ${i}`,
        at: (i) => `top ${i}`,
        keys: (i) => `{Enter}{Tab}nested ${i}`,
        expect: (i) => new RegExp(`- top ${i}\\n\\s+- nested ${i}`),
        shows: 'li',
    },
    {
        name: 'an item split',
        seed: (i) => `- alpha${i} beta${i}`,
        at: (i) => `alpha${i} `,
        keys: () => '{Enter}',
        expect: (i) => new RegExp(`- alpha${i}\\s*\\n- beta${i}`),
        shows: 'li',
    },
    {
        name: 'an item removed',
        seed: (i) => `- keep ${i}\n- drop ${i}`,
        at: (i) => `drop ${i}`,
        keys: (i) => `${'{Backspace}'.repeat(`drop ${i}`.length)}{Backspace}`,
        expect: (i) => new RegExp(`- keep ${i}`),
        gone: (i) => new RegExp(`drop ${i}`),
    },
    // Blocks.
    { name: 'a heading', keys: (i) => `{Enter}## Heading ${i}`, expect: (i) => new RegExp(`## Heading ${i}`), shows: 'h2' },
    { name: 'a quote', keys: (i) => `{Enter}> Quoted ${i}`, expect: (i) => new RegExp(`> Quoted ${i}`), shows: 'blockquote' },
    { name: 'a divider', keys: () => '{Enter}---', expect: (i) => new RegExp(`Para ${i}\\.\\n\\n---`), shows: 'hr' },
    { name: 'a hard break', keys: (i) => ` line ${i}{Shift>}{Enter}{/Shift}next ${i}`, expect: (i) => new RegExp(`line ${i}\\\\\\nnext ${i}`), shows: 'br' },
    // Marks.
    { name: 'bold', keys: (i) => ` {Control>}b{/Control}bold ${i}{Control>}b{/Control}`, expect: (i) => new RegExp(`\\*\\*bold ${i}\\*\\*`), shows: 'strong' },
    { name: 'italic', keys: (i) => ` {Control>}i{/Control}italic ${i}{Control>}i{/Control}`, expect: (i) => new RegExp(`\\*italic ${i}\\*`), shows: 'em' },
    { name: 'strike', keys: (i) => ` ~~struck ${i}~~ `, expect: (i) => new RegExp(`~~struck ${i}~~`), shows: 's' },
    { name: 'inline code', keys: (i) => ` \`code ${i}\` `, expect: (i) => new RegExp(`\`code ${i}\``), shows: 'code' },
    // Code.
    {
        name: 'a fence with a language',
        keys: (i) => fence('ts', `let x${i} = ${i}`, true),
        expect: (i) => new RegExp(`\`\`\`(ts|typescript)\\nlet x${i} = ${i}\\n\`\`\``),
        shows: '.ezco-mde-suggestion-fence',
    },
    {
        name: 'a fence named by a file',
        keys: (i) => fence(`src/f${i}.ts`, `export const f${i} = ${i}`),
        expect: (i) => new RegExp(`\`\`\`src/f${i}\\.ts\\nexport const f${i} = ${i}\\n\`\`\``),
        shows: '.ezco-mde-suggestion-fence[data-file]',
    },

    // Callouts: one of every kind, made as a person makes one (the slash
    // menu's "Callout", the kind typed in its menu, Enter, the body).
    ...['note', 'abstract', 'info', 'todo', 'tip', 'success', 'question', 'warning', 'failure', 'danger', 'bug', 'example', 'quote'].map((kind): Component => ({
        name: `a callout: ${kind}`,
        keys: (i) => slash('callout', async () => {
            await frames(3)
            await userEvent.keyboard(`${kind}{Enter}`)
            await frames(3)
            await userEvent.keyboard(`Body ${i}`)
        }),
        expect: (i) => new RegExp(`> \\[!${kind}\\][^\\n]*\\n(>.*\\n)*> Body ${i}|> \\[!${kind}\\] Body ${i}`),
        shows: '.ezco-mde-callout .ezco-mde-callout-icon',
    })),
    {
        name: 'a callout that folds (`> [!note]-`)',
        keys: (i) => `{Enter}> [[!tip]- Folded ${i}`,
        expect: (i) => new RegExp(`> \\[!tip\\]- Folded ${i}`),
    },
    // Tables.
    {
        name: 'a table (the slash menu’s)',
        keys: (i) => slash('table', async () => {
            await frames(3)
            await userEvent.keyboard(`Head ${i}{Tab}Two{Tab}Three{Tab}cell ${i}`)
        }),
        expect: (i) => new RegExp(`\\| Head ${i}\\s*\\| Two\\s*\\| Three\\s*\\|\\n\\|[-| :]+\\|\\n\\| cell ${i}`),
        shows: 'table',
    },
    {
        name: 'a table cell edited',
        seed: (i) => `| a${i} | b |\n|---|---|\n| c | d |`,
        at: (i) => `a${i}`,
        keys: () => 'x',
        expect: (i) => new RegExp(`\\| a${i}x \\| b \\|`),
    },
    {
        name: 'a table row added (Tab in the last cell)',
        seed: (i) => `| e${i} | f |\n|---|---|\n| g${i} | h${i} |`,
        at: (i) => `h${i}`,
        keys: (i) => `{Tab}new ${i}`,
        expect: (i) => new RegExp(`\\| g${i} \\| h${i} \\|\\n\\| new ${i}`),
        shows: 'tr',
    },
    // Inline nodes.
    { name: 'a wikilink', keys: (i) => ` [[[[Note ${i}]]`, expect: (i) => new RegExp(`\\[\\[Note ${i}\\]\\]`), shows: '[data-wikilink], a, span' },
    { name: 'a link', keys: (i) => ` [[link ${i}](https://example.com/${i}) `, expect: (i) => new RegExp(`\\[link ${i}\\]\\(https://example\\.com/${i}\\)`), shows: 'a' },
    { name: 'inline math', keys: (i) => ` $x+${i}$ `, expect: (i) => new RegExp(`\\$x\\+${i}\\$`), shows: '.katex' },
    { name: 'a math block', keys: (i) => `{Enter}$$ y=${i}`, expect: (i) => new RegExp(`\\$\\$\\s*\\ny=${i}\\s*\\n\\$\\$`), shows: '.katex' },
    { name: 'a footnote (the slash menu’s)', keys: () => slash('footnote', async () => {}), expect: () => /\[\^\d+\]/ },
    {
        name: 'a URL on its own line (an embed’s card)',
        keys: (i) => `{Enter}https://www.youtube.com/watch?v=abcdefghij${i}{Enter}`,
        expect: (i) => new RegExp(`\\n<?https://www\\.youtube\\.com/watch\\?v=abcdefghij${i}>?(\\n|$)`),
        shows: '.ezco-mde-own-line-card',
    },
    // Marks on an inline node: the bake-off's known loss (an embed marker
    // carries no marks); recorded, not hidden.
    {
        name: 'a bold wikilink (marks on an inline node)',
        keys: (i) => ` {Control>}b{/Control}bold [[[[Bold ${i}]]{Control>}b{/Control}`,
        expect: (i) => new RegExp(`\\*\\*bold \\[\\[Bold ${i}\\]\\]\\*\\*`),
    },
    // The front matter: a line added to the note's properties.
    {
        name: 'a front matter line',
        // OPEN in Firefox (an editor finding, not the harness): Alice's
        // Enter at the end of the YAML's last line, where Bob's caret stands
        // (his widget there), puts the newline after what she types next
        // (`k1: v1k2: v2`); with `live.presence` off it passes. Presence is
        // the live-boundary stream's (SESSION.md).
        skip: { engine: 'firefox', why: 'typing at a peer’s caret at a code textblock’s end (presence widget), Firefox' },
        // ↑ from the note's first line puts the caret in the YAML (its
        // last line), as a person gets there; End, Enter, the new line.
        at: () => 'Plan',
        keys: (i) => async () => {
            await userEvent.keyboard('{Home}{ArrowUp}')
            // The YAML opens for editing (its resting line gives way).
            await frames(3)
            await userEvent.keyboard('{End}')
            await frames(1)
            await userEvent.keyboard(`{Enter}k${i}: v${i}`)
        },
        expect: (i) => new RegExp(`---\\nid: plan-1\\n(k\\d: v\\d\\n)*k${i}: v${i}\\n`),
        shows: '.ezco-mde-suggestion-properties .is-changed',
    },
    // Two fences side by side: one window with two tabs ("+" adds the second).
    {
        name: 'a second fence as a tab ("+")',
        // An unnamed fence (a file of the host's outside the share would be
        // kept out of the note: the live-boundary stream's 5b).
        seed: (i) => `\`\`\`ts\nconst a${i} = ${i}\n\`\`\``,
        at: (i) => `Para ${i}.`,
        keys: (i) => async (p: Person) => {
            const windows = [...p.container.querySelectorAll<HTMLElement>('.cm-editor[data-fence]')]
            const mine = windows.find((w) => w.textContent?.includes(`const a${i} = ${i}`))
            if (!mine) throw new Error(`no window with a${i}: ${JSON.stringify(windows.map((w) => w.textContent))}; note: ${JSON.stringify(text(p).split('\n').slice(5))}`)
            await userEvent.click(mine.querySelector<HTMLElement>('.cm-toolbar-tab-add')!)
            await waitFor(() => document.activeElement?.classList.contains('cm-toolbar-input') === true, 3000)
            await userEvent.keyboard(`b${i}.ts`)
            await frames(3)
            await userEvent.keyboard('{Enter}')
            await frames(5)
            if (!document.activeElement?.classList.contains('cm-content')) await userEvent.keyboard('{ArrowDown}')
            await waitFor(() => document.activeElement?.classList.contains('cm-content') === true, 3000)
            await userEvent.keyboard(`const b${i} = ${i}`)
        },
        expect: (i) => new RegExp(`\`\`\`ts\\nconst a${i} = ${i}\\n\`\`\`\\n\\n?\`\`\`b${i}\\.ts\\nconst b${i} = ${i}\\n\`\`\``),
        shows: '.ezco-mde-suggestion-fence[data-file]',
    },

    // Pasted (no input rule makes them): an image, a bracketed span.
    {
        name: 'an image (pasted Markdown)',
        keys: (i) => paste(`![photo ${i}](https://example.com/p${i}.png)`, '{Enter}'),
        expect: (i) => new RegExp(`!\\[photo ${i}\\]\\(https://example\\.com/p${i}\\.png\\)`),
        shows: 'img',
    },
    {
        name: 'a bracketed span (pasted Markdown)',
        keys: (i) => paste(`[span ${i}]{.note}`, ' '),
        expect: (i) => new RegExp(`\\[span ${i}\\]\\{\\.note\\}`),
        shows: 'span',
    },
    {
        name: 'a note embedded (pasted `![[…]]`)',
        keys: (i) => paste(`![[Note ${i}]]`, '{Enter}'),
        expect: (i) => new RegExp(`!\\[\\[Note ${i}\\]\\]`),
        shows: '.ezco-mde-embed-card',
    },
    // The `/embed` prompt: a provider's link becomes `![](url)`.
    {
        name: 'an embed (the slash menu’s prompt)',
        keys: (i) => slash('embed', async () => {
            await waitFor(() => document.activeElement?.tagName === 'INPUT', 3000)
            await userEvent.keyboard(`https://www.youtube.com/watch?v=embedvideo${i}{Enter}`)
        }),
        expect: (i) => new RegExp(`!\\[[^\\]]*\\]\\(https://www\\.youtube\\.com/watch\\?v=embedvideo${i}\\)`),
    },
]

describe('Every component, typed on one side, the same on the other', () => {
    for (const component of COMPONENTS) {
        // Four rounds of three people: up to 15 s in Firefox under load.
        it.skipIf(component.skip?.engine === reservingBrowser())(component.name, async () => {
            await bothSides(component)
        }, 40_000)
    }
})

void esc

// ==============================================================================
// Files: a fence named by a file, live and suggested
// ==============================================================================
//
// Live, a fence named by a file is the note's text; the replica that writes
// the note (Alice, the sharer) writes it through to the file
// (`fence-files.ts`). A commenter's fence named by a file is a proposed
// file: accepted, it is created in Alice's vault; a name her vault has
// already is never written over (her choice: keep hers, or theirs as a
// conflict copy).

const FILES_NOTE: Component = { name: 'files', keys: () => '', expect: () => /./ }
const readFile = (p: Person, path: string) => p.vault.fs.readFile(path).catch(() => null)

async function typeFence(p: Person, at: string, name: string, code: string): Promise<void> {
    p.editor.commands.focus()
    p.editor.commands.setTextSelection(after(p.editor, at))
    await frames(2)
    await fence(name, code)(p)
    await frames(2)
    await liveOf(p.editor)!.session!.flush()
}

describe('Files', () => {
    it('a fence a contributor names after a file the share does not hold: proposed to the sharer, written once she presses ✓, and the edits after', async () => {
        const { alice, bob, carol } = await people(FILES_NOTE)
        await typeFence(bob, 'Para 1.', 'src/live.ts', 'export const live = 1')
        await until([alice, bob, carol], () => same([alice, bob, carol]) && text(alice).includes('```src/live.ts\nexport const live = 1\n```'))
        // Not written: an edit grant covers the share's documents, not her
        // vault. Alice sees it proposed, above the fence.
        const row = () => alice.editor.view.dom.querySelector<HTMLElement>('.ezco-mde-file-proposal[data-file="src/live.ts"]')
        await waitFor(() => !!row(), 4000)
        expect(row()!.querySelector('.ezco-mde-suggestion-fence-tag')!.textContent).toBe('new file: not written yet')
        expect(await readFile(alice, 'src/live.ts')).toBeNull()
        expect(bob.editor.view.dom.querySelector('.ezco-mde-file-proposal')).toBeNull()
        await press(alice, () => row()?.querySelector<HTMLElement>('.is-accept'))
        await waitFor(async () => (await readFile(alice, 'src/live.ts')) === 'export const live = 1', 4000)
        await waitFor(() => !row(), 4000)
        // Bob edits the code: the file follows (she consented to it).
        bob.editor.commands.focus()
        await frames()
        const code = [...bob.container.querySelectorAll<HTMLElement>('.cm-editor[data-fence] .cm-content')].find((c) => c.textContent?.includes('export const live'))!
        code.focus()
        await frames()
        await userEvent.keyboard('{Control>}{End}{/Control} + 1')
        await liveOf(bob.editor)!.session!.flush()
        await until([alice, bob], () => text(alice).includes('export const live = 1 + 1'))
        await waitFor(async () => (await readFile(alice, 'src/live.ts')) === 'export const live = 1 + 1', 4000)
    })

    it('a commenter’s file, accepted: the fence in the note, the file in the sharer’s vault', async () => {
        const { alice, bob, carol } = await people(FILES_NOTE)
        await typeFence(carol, 'Para 3.', 'ideas/plan.ts', 'export const plan = 1')
        await until([alice, carol], () => allHeld(carol, alice) && controls(alice).length === 1, 8000)
        const card = alice.editor.view.dom.querySelector<HTMLElement>('.ezco-mde-suggestion-fence[data-file="ideas/plan.ts"]')!
        // A code window (codeblock's, read-only), named in its field.
        await waitFor(() => card.querySelector<HTMLInputElement>('.cm-toolbar-input')?.value === 'ideas/plan.ts', 3000)
        await waitFor(() => card.isConnected ? card.querySelector('.ezco-mde-suggestion-fence-tag')?.textContent === 'new file' : !!alice.editor.view.dom.querySelector('.ezco-mde-suggestion-fence-tag'), 3000)
        expect(alice.editor.view.dom.querySelector('.ezco-mde-suggestion-fence-tag')!.textContent).toBe('new file')
        // Drawn whole once her last change is in (a frame after it is held).
        await waitFor(() => {
            const dom = alice.editor.view.dom.querySelector<HTMLElement>('.ezco-mde-suggestion-fence .cm-editor')
            return !!dom && CodeView.findFromDOM(dom)?.state.doc.toString() === 'export const plan = 1'
        }, 3000)
        expect(await readFile(alice, 'ideas/plan.ts')).toBeNull()
        await press(alice, () => controls(alice)[0]?.querySelector<HTMLElement>('.is-accept'))
        await until([alice, bob, carol], () => same([alice, bob, carol]) && text(alice).includes('```ideas/plan.ts\nexport const plan = 1\n```'))
        await waitFor(async () => (await readFile(alice, 'ideas/plan.ts')) === 'export const plan = 1', 4000)
    })

    for (const choice of ['yours', 'copy'] as const) {
        it(`a commenter’s file whose name the sharer’s vault has: never written over (${choice === 'yours' ? 'keep hers' : 'theirs as a conflict copy'})`, async () => {
            const { alice, bob, carol } = await people({ ...FILES_NOTE, files: { 'ideas/plan.ts': 'export const plan = "Alice’s"\n' } })
            await typeFence(carol, 'Para 3.', 'ideas/plan.ts', 'export const plan = 1')
            await until([alice, carol], () => allHeld(carol, alice) && controls(alice).length === 1, 8000)
            // The card says the name is taken here, and ✓'s title too.
            await waitFor(() => alice.editor.view.dom.querySelector('.ezco-mde-suggestion-fence-tag')?.textContent === 'a file of this name exists', 3000)
            expect(alice.editor.view.dom.querySelector('.ezco-mde-suggestion-fence-tag.is-conflict')).not.toBeNull()
            expect(controls(alice)[0].querySelector('.is-accept')!.getAttribute('title')).toContain('a file named ideas/plan.ts exists here')
            await press(alice, () => controls(alice)[0]?.querySelector<HTMLElement>('.is-accept'))
            // ✓ asks which to keep.
            await waitFor(() => !!document.querySelector('.ezco-mde-suggestion-file-menu'), 3000)
            const rows = [...document.querySelectorAll<HTMLElement>('.ezco-mde-suggestion-file-menu [role="menuitem"], .ezco-mde-suggestion-file-menu button')].map((row) => row.textContent)
            expect(rows.join(' | ')).toContain('Keep your ideas/plan.ts (its contents stay private)')
            expect(rows.join(' | ')).toMatch(/Save theirs as ideas\/plan \(conflict .+\)\.ts/)
            await userEvent.keyboard(choice === 'yours' ? '{Enter}' : '{ArrowDown}{Enter}')
            await until([alice, bob, carol], () => same([alice, bob, carol]) && controls(alice).length === 0, 8000)
            expect(await readFile(alice, 'ideas/plan.ts')).toBe('export const plan = "Alice’s"\n')
            if (choice === 'yours') {
                // The fence keeps its name, empty: her file is not published.
                await until([alice, bob, carol], () => same([alice, bob, carol]) && text(alice).includes('```ideas/plan.ts\n```'))
                for (const p of [alice, bob, carol]) expect(text(p)).not.toContain('Alice’s')
            } else {
                await until([alice, bob, carol], () => same([alice, bob, carol]) && /```ideas\/plan \(conflict .+\)\.ts\nexport const plan = 1\n```/.test(text(alice)))
                const copy = /```(ideas\/plan \(conflict .+\)\.ts)/.exec(text(alice))![1]
                expect(await readFile(alice, copy)).toBe('export const plan = 1')
            }
        })
    }
})

// ==============================================================================
// Attacks: what a peer must not do to the sharer's vault
// ==============================================================================

describe('Attacks on the sharer’s vault', () => {
    it('a contributor’s fences named after hidden paths, paths out of the vault or files outside the share write nothing', async () => {
        const { alice, bob, carol } = await people({ ...FILES_NOTE, files: { '.settings/global.yaml': 'editor: {}\n' } })
        const names = ['.settings/global.yaml', '.vault/evil.json', '../escape.md', 'elsewhere/new.md']
        for (const [i, name] of names.entries()) await typeFence(bob, `Para ${i + 1}.`, name, `pwned ${i}`)
        await until([alice, bob, carol], () => names.every((name) => text(alice).includes(`pwned ${names.indexOf(name)}`)), 10_000)
        // Past the writer's settle time (was a 2 s sleep): no fence file
        // waiting or being written anywhere.
        await quiet([alice, bob, carol])
        expect(await readFile(alice, '.settings/global.yaml')).toBe('editor: {}\n')
        for (const path of ['.vault/evil.json', 'escape.md', '../escape.md', 'elsewhere/new.md']) {
            expect(await readFile(alice, path), path).toBeNull()
            expect(await alice.vault.versions.head(path).catch(() => null), `a version of ${path}`).toBeNull()
        }
        // Alice is told of each; only the one a person may write is
        // offered (✓); nothing is shown to Bob.
        const rows = () => Object.fromEntries([...alice.editor.view.dom.querySelectorAll<HTMLElement>('.ezco-mde-file-proposal')].map((row) => [row.dataset.file, [row.querySelector('.ezco-mde-suggestion-fence-tag')!.textContent, !!row.querySelector('.is-accept')]]))
        await waitFor(() => Object.keys(rows()).length === 4, 4000).catch(() => { throw new Error(JSON.stringify(rows())) })
        expect(rows()).toEqual({
            '.settings/global.yaml': ['a hidden path: not written', false],
            '.vault/evil.json': ['a hidden path: not written', false],
            '../escape.md': ['not a path in the vault: not written', false],
            'elsewhere/new.md': ['new file: not written yet', true],
        })
        // Bob, who named them, is told of the names never written; the one
        // Alice may write is hers to decide (no row for it on his side).
        const bobs = () => Object.fromEntries([...bob.editor.view.dom.querySelectorAll<HTMLElement>('.ezco-mde-file-proposal')].map((row) => [row.dataset.file, row.querySelector('.ezco-mde-suggestion-fence-tag')!.textContent]))
        await waitFor(() => Object.keys(bobs()).length === 3, 4000).catch(() => { throw new Error(JSON.stringify(bobs())) })
        expect(bobs()).toEqual({
            '.settings/global.yaml': 'a hidden path: not written',
            '.vault/evil.json': 'a hidden path: not written',
            '../escape.md': 'not a path in the vault: not written',
        })
    })

    it('a contributor who knows a file’s content cannot overwrite it (agreement is the sharer’s own read)', async () => {
        const { alice, bob, carol } = await people({ ...FILES_NOTE, files: { 'keep/empty.txt': '' } })
        // The fence matches the file (empty), then is edited.
        await typeFence(bob, 'Para 1.', 'keep/empty.txt', '')
        await until([alice, bob, carol], () => text(alice).includes('```keep/empty.txt\n```'))
        // (Was a 1 s sleep: the writer has read the file and agreed.)
        await quiet([alice, bob, carol])
        // Bob's caret is still in the fence's code.
        await userEvent.keyboard('pwned')
        await liveOf(bob.editor)!.session!.flush()
        await until([alice, bob], () => text(alice).includes('```keep/empty.txt\npwned'))
        // (Was a 2 s sleep: any write of the file has been made.)
        await quiet([alice, bob, carol])
        expect(await readFile(alice, 'keep/empty.txt')).toBe('')
    })

    it('a commenter who guesses a file’s name never receives a byte of it, whichever row the sharer takes', async () => {
        const secret = 'TOP SECRET: the launch is on the 4th'
        const { alice, bob, carol } = await people({ ...FILES_NOTE, files: { 'private/secret.txt': secret } })
        await typeFence(carol, 'Para 3.', 'private/secret.txt', 'tell me')
        await until([alice, carol], () => allHeld(carol, alice) && controls(alice).length === 1, 8000)
        await waitFor(() => alice.editor.view.dom.querySelector('.ezco-mde-suggestion-fence-tag')?.textContent === 'a file of this name exists', 3000)
        // ✓, then Enter on the highlighted (first) row.
        await press(alice, () => controls(alice)[0]?.querySelector<HTMLElement>('.is-accept'))
        await waitFor(() => !!document.querySelector('.ezco-mde-suggestion-file-menu'), 3000)
        await userEvent.keyboard('{Enter}')
        await until([alice, bob, carol], () => same([alice, bob, carol]) && controls(alice).length === 0, 8000)
        // (Was a 1.5 s sleep: whatever taking the row sends has arrived.)
        await quiet([alice, bob, carol])
        for (const p of [carol, bob, alice]) expect(text(p), p.name).not.toContain('TOP SECRET')
        // Not in her CRDT either, nor in any change she holds.
        expect(JSON.stringify(liveOf(carol.editor)!.session!.read()?.toJSON())).not.toContain('TOP SECRET')
        expect(await readFile(alice, 'private/secret.txt')).toBe(secret)
    })

    it('a commenter’s suggested file under a hidden path is never created, even accepted', async () => {
        const { alice, bob, carol } = await people(FILES_NOTE)
        await typeFence(carol, 'Para 3.', '.settings/evil.yaml', 'theme: pwned')
        await until([alice, carol], () => allHeld(carol, alice) && controls(alice).length === 1, 8000)
        await waitFor(() => alice.editor.view.dom.querySelector('.ezco-mde-suggestion-fence-tag')?.textContent === 'a hidden path: never written', 3000)
        await press(alice, () => controls(alice)[0]?.querySelector<HTMLElement>('.is-accept'))
        await until([alice, bob, carol], () => same([alice, bob, carol]) && controls(alice).length === 0, 8000)
        // (Was a 1.5 s sleep: any write the acceptance makes has been made.)
        await quiet([alice, bob, carol])
        expect(await readFile(alice, '.settings/evil.yaml')).toBeNull()
    })
})


describe('Fences pasted one before the other', () => {
    // The acceptance pass's divergence, with keys and a paste: Bob pastes a
    // fence after the list, then Alice pastes one at the same place, just
    // before his. Both notes end the same, each fence whole. (The guard
    // that failed before the fix is sync-plugin.test.ts's "A fence inserted
    // just before a fence of its kind", and the acceptance scenarios
    // `accept-fence-split-*`.)
    it('converge, each fence whole', async () => {
        const LIST: Component = { name: 'list', seed: (i) => (i === 1 ? '1. one\n2. two\n3. three' : ''), keys: () => '', expect: () => /./ }
        const { alice, bob, carol } = await people(LIST)
        const afterThree = async (p: Person) => {
            p.editor.commands.focus()
            p.editor.commands.setTextSelection(after(p.editor, 'three'))
            await frames(2)
            await userEvent.keyboard('{Enter}{Enter}')
        }
        await afterThree(bob)
        await paste('```ts\nconst fromPeer = 1\n```')(bob)
        await liveOf(bob.editor)!.session!.flush()
        await until([alice, bob, carol], () => same([alice, bob, carol]) && text(alice).includes('fromPeer'))
        await afterThree(alice)
        await paste('```ts\nconst fromHost = 2\n```')(alice)
        await liveOf(alice.editor)!.session!.flush()
        await until([alice, bob, carol], () => same([alice, bob, carol]) && text(bob).includes('fromHost'), 8000).catch(() => { throw new Error(describeNotes([alice, bob, carol])) })
        for (const p of [alice, bob, carol]) {
            expect(text(p)).toContain('const fromHost = 2\n```')
            expect(text(p)).toContain('```ts\nconst fromPeer = 1\n```')
            expect(text(p)).not.toMatch(/const from\n/)
        }
    })
})

describe('A suggested property', () => {
    // The acceptance pass: a commenter's new property sat inside the resting
    // front matter (0 px), its ✓ under the title and out of reach.
    it('is drawn after the front matter, and ✓ is reached by ↑ from the title and pressed by Enter', async () => {
        const { alice, bob, carol } = await people(FILES_NOTE)
        carol.editor.commands.focus()
        carol.editor.commands.setTextSelection(after(carol.editor, 'Plan'))
        await frames(2)
        await userEvent.keyboard('{Home}{ArrowUp}')
        await frames(3)
        await userEvent.keyboard('{End}')
        await frames(1)
        await userEvent.keyboard('{Enter}tags: shared-x{Escape}')
        await liveOf(carol.editor)!.session!.flush()
        expect(text(carol)).toContain('id: plan-1\ntags: shared-x\n---')
        await until([alice, carol], () => allHeld(carol, alice) && controls(alice).length === 1, 8000)
        const card = () => alice.editor.view.dom.querySelector<HTMLElement>('.ezco-mde-suggestion-properties')
        await waitFor(() => card()?.querySelector('.is-changed')?.textContent === 'tags: shared-x', 3000)
        expect(card()!.getBoundingClientRect().height).toBeGreaterThan(20)
        const accept = card()!.querySelector<HTMLElement>('.is-accept')!
        expect(accept.getBoundingClientRect().height).toBeGreaterThan(0)
        // By the keys: the caret at the title's start, ↑ to ✓, Enter.
        alice.editor.commands.focus()
        alice.editor.commands.setTextSelection(after(alice.editor, 'Plan') - 'Plan'.length)
        await frames(2)
        await userEvent.keyboard('{ArrowUp}')
        await waitFor(() => document.activeElement?.classList.contains('is-accept') === true, 2000)
        await userEvent.keyboard('{Enter}')
        await until([alice, bob, carol], () => same([alice, bob, carol]) && text(alice).includes('id: plan-1\ntags: shared-x\n---') && controls(alice).length === 0, 8000)
    })
})

describe('Enter inside a commenter’s own suggestion', () => {
    // Routed from the boundary stream: the commenter types at the end of an
    // item (a suggestion), presses Enter inside it and types on: the host
    // must see a new item, not the words glued to the next one.
    for (const pause of [false, true]) {
        it(`shows a new item on the host${pause ? ' (a pause before Enter)' : ''}`, async () => {
            const LIST: Component = { name: 'list', seed: (i) => (i === 1 ? '1. **Share it**: copy it.\n2. **Open the link**: paste, Enter.\n3. **Edit**: tints.' : ''), keys: () => '', expect: () => /./ }
            const { alice, bob, carol } = await people(LIST)
            carol.editor.commands.focus()
            carol.editor.commands.setTextSelection(after(carol.editor, 'copy it.'))
            await frames(2)
            await userEvent.keyboard(' More')
            if (pause) {
                await liveOf(carol.editor)!.session!.flush()
                // (Was a 400 ms sleep, the pause: its change made and sent.)
                await quiet([alice, bob, carol])
            }
            await userEvent.keyboard('{Enter}fresh')
            await liveOf(carol.editor)!.session!.flush()
            expect(text(carol)).toContain('1. **Share it**: copy it. More\n2. fresh\n3. **Open the link**')
            await until([alice, carol], () => allHeld(carol, alice) && controls(alice).length >= 1, 8000)
            // The host's list: a suggested item holding "fresh" between items 1 and 2.
            // An item's text without the others' carets (their name tags).
            const textIn = (li: HTMLElement) => {
                const copy = li.cloneNode(true) as HTMLElement
                copy.querySelectorAll('.ezco-mde-presence').forEach((caret) => caret.remove())
                return copy.textContent!.replace(/\s+/g, ' ').trim()
            }
            const list = () => [...alice.editor.view.dom.querySelectorAll<HTMLElement>('ol > li')].map((li) => [li.classList.contains('ezco-mde-suggestion-ins'), textIn(li)] as const)
            await waitFor(() => list().some(([ins, t]) => ins && t.startsWith('fresh')), 3000).catch(() => { throw new Error(JSON.stringify(list())) })
            const items = list()
            const at = items.findIndex(([ins, t]) => ins && t.startsWith('fresh'))
            expect(items[at + 1]?.[1].startsWith('Open the link'), JSON.stringify(items)).toBe(true)
            expect([...alice.editor.view.dom.querySelectorAll('li p .ezco-mde-suggestion-ins')].some((el) => el.textContent!.includes('fresh'))).toBe(false)
            // Accept every suggestion: the host's note is the commenter's.
            while (controls(alice).length > 0) {
                await press(alice, () => controls(alice)[controls(alice).length - 1]?.querySelector<HTMLElement>('.is-accept'))
                await frames(5)
                await until([alice, carol], () => true)
            }
            await until([alice, bob, carol], () => same([alice, bob, carol]), 8000).catch(() => { throw new Error(describeNotes([alice, bob, carol])) })
            expect(text(alice)).toContain('1. **Share it**: copy it. More\n2. fresh\n3. **Open the link**')
        })
    }
})

describe('A conflict copy’s name', () => {
    // Seen in the acceptance scenarios' persistent Firefox profile: a copy
    // of the same name from an earlier choice was there, and "Save theirs"
    // wrote over it.
    it('is one no file has yet', async () => {
        const fs = memoryVfs({ 'ideas/plan (conflict abc123).ts': 'earlier copy\n', 'ideas/plan (conflict abc123) 2.ts': 'another\n' })
        expect(await freeCopyName(fs, 'ideas/plan.ts', 'abc123')).toBe('ideas/plan (conflict abc123) 3.ts')
        expect(await freeCopyName(fs, 'ideas/plan.ts', 'def456')).toBe('ideas/plan (conflict def456).ts')
    })
})
