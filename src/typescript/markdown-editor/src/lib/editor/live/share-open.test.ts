// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { userEvent } from 'vitest/browser'
import { shareLink } from '@joinezco/vault'
import { frames, getMarkdownContent, waitFor } from '../../../test/utils'
import { harnessFor, type Person } from '../../../test/live/people'
import { shareOf } from './share'
import { liveOf } from './live'
import { initLive } from './sync-plugin'

/**
 * Opening a share writes nothing a holder may not write: a reader's or a
 * commenter's editor reads the shared note (its fences named by files,
 * its front matter) silently, creating no file, assigning no id, logging
 * no refusal. A contributor's opens as it always did.
 */

const { person, until, quiet, text } = harnessFor()

/** A note naming a file the share does not hold, and one with no `id:`. */
const NOTE = ['---', 'id: plan-1', '---', '', '# Plan', '', 'First paragraph.', '', '```src/App.tsx', 'export const app = 1', '```', '', 'Second paragraph.'].join('\n')
const NO_ID = ['# Plan, loose', '', 'A note with no front matter.'].join('\n')

// Every console error and warning, and every unhandled rejection, of a test.
let logged: string[] = []
const original = { error: console.error, warn: console.warn }
const rejection = (event: PromiseRejectionEvent) => logged.push(`unhandled: ${String(event.reason?.stack ?? event.reason)}`)
beforeEach(() => {
    logged = []
    console.error = (...args: unknown[]) => {
        logged.push(`error: ${args.map((a) => String((a as Error)?.stack ?? a)).join(' ')}`)
        original.error(...args)
    }
    console.warn = (...args: unknown[]) => {
        logged.push(`warn: ${args.map((a) => String((a as Error)?.stack ?? a)).join(' ')}`)
        original.warn(...args)
    }
    window.addEventListener('unhandledrejection', rejection)
})
afterEach(() => {
    console.error = original.error
    console.warn = original.warn
    window.removeEventListener('unhandledrejection', rejection)
})

/** Alice shares `path` (holding `note`); `name` joins it with `rights`. */
async function sharedWith(rights: 'read' | 'comment' | 'edit', note = NOTE, path = 'notes/plan.md', aliceAssigns = true): Promise<{ alice: Person; holder: Person }> {
    const alice = await person('alice', { [path]: note }, path, aliceAssigns ? {} : { frontMatter: {} })
    await shareOf(alice.editor)!.make({ scope: 'note', rights: 'edit' })
    const link = await shareLink(shareOf(alice.editor)!.state!.share, { rights, peers: [alice.transport.address], open: path })
    // The holder's editor has a note of its own open (so its front matter
    // looks after every note it loads), and opens the link in it.
    const holder = await person(rights === 'read' ? 'dave' : rights === 'comment' ? 'carol' : 'bob', { 'notes/own.md': '---\nid: own-1\n---\n\n# Plan of my own' }, 'notes/own.md')
    await shareOf(holder.editor)!.open(link)
    await waitFor(() => text(holder).includes('paragraph') || text(holder).includes('no front matter'), 5000)
    // A fence's open, an autosave (its debounce) and a sync done (was a
    // 1.5 s sleep, "long enough" for them).
    await quiet([alice, holder])
    return { alice, holder }
}

/** Every path a replica's log holds a version of. */
async function versioned(p: Person): Promise<string[]> {
    const log = shareOf(p.editor)!.state!.share.log
    const out: string[] = []
    for (const path of ['notes/plan.md', 'notes/loose.md', 'src/App.tsx']) if (await log.head(path)) out.push(path)
    return out
}

/** The refusals and errors logged, without the noise unrelated to opening. */
// (Not the browser's "ResizeObserver loop completed with undelivered
// notifications": a layout notice of the page, which vitest's error
// catcher logs as an error (in Firefox as its stack alone, from the
// catcher's own file), and nothing of the share's. It showed once the test
// waited by frames instead of a 500 ms sleep.)
const problems = () => logged.filter((line) => /Refused|EACCES|RefusedError|error:|unhandled:/.test(line) && !/ResizeObserver loop completed with undelivered notifications|@vitest\/browser\/dist\/client\/error-catcher\.js/.test(line))

describe('Opening a share under a grant that may not write', () => {
    for (const rights of ['comment', 'read'] as const) {
        it(`creates no file, writes no version and logs nothing (a ${rights} link)`, async () => {
            const { alice, holder } = await sharedWith(rights)
            expect(problems()).toEqual([])
            // The note reads as Alice wrote it, the fence too: its file is
            // missing here, so the block shows the body the note has (what any
            // reader of the note's Markdown sees), and the file stays missing.
            expect(text(holder)).toBe(NOTE)
            const block = holder.container.querySelector('.ezco-mde-body .cm-editor[data-fence]') as HTMLElement | null
            expect(block).not.toBeNull()
            expect(block!.querySelector('.cm-content')!.textContent).toBe('export const app = 1')
            // Shown, not editable: an edit could not be saved.
            expect(block!.querySelector('.cm-content')!.getAttribute('contenteditable')).toBe('false')
            // The shared note's file is as Alice's replica has it.
            const store = shareOf(holder.editor)!.state!.share.store
            expect(await store.readFile('notes/plan.md')).toBe(await shareOf(alice.editor)!.state!.share.store.readFile('notes/plan.md'))
            for (const p of [alice, holder]) {
                expect(await versioned(p)).toEqual(['notes/plan.md'])
                expect(await shareOf(p.editor)!.state!.share.store.exists('src/App.tsx')).toBe(false)
            }
            // (Alice's own editor, on her vault's note, made the file in her
            // vault when it opened, as a contributor's does: not the share's.)
            // Nothing alarming in the status.
            expect(liveOf(holder.editor)!.unsavable()).toBe('role')
            // The note takes no typing (nothing typed could be saved), the
            // save dot does not claim it saved, the status says why.
            expect(holder.editor.view.editable).toBe(false)
            const before = text(holder)
            holder.editor.view.dom.focus()
            await userEvent.keyboard('typed')
            await frames(2)
            expect(text(holder)).toBe(before)
            const dot = holder.container.querySelector('.ezco-mde-save-dot') as HTMLElement | null
            expect(!dot || dot.hidden).toBe(true)
            await waitFor(() => (holder.container.querySelector('.ezco-mde-live-status') as HTMLElement | null)?.title.includes(rights === 'read' ? 'read only' : 'comment only') === true, 2000)
        })
    }

    it('assigns no id to a note it may not edit', async () => {
        // Alice's editor assigns no ids, so the note is shared without one.
        const { alice, holder } = await sharedWith('comment', NO_ID, 'notes/loose.md', false)
        expect(problems()).toEqual([])
        // Carol's editor would assign one (the harness' `assignId`), but
        // takes the note as it came and adds nothing.
        expect(getMarkdownContent(holder.editor)).toBe(NO_ID)
        const shared = await shareOf(holder.editor)!.state!.share.store.readFile('notes/loose.md')
        expect(getMarkdownContent(holder.editor)).toBe(shared.replace(/\n+$/, ''))
        expect(await versioned(holder)).toEqual(await versioned(alice))
    })

    it('goes live under a comment grant without a refusal', async () => {
        await initLive()
        const { alice, holder } = await sharedWith('comment')
        await liveOf(alice.editor)!.start()
        await liveOf(holder.editor)!.start()
        await until([alice, holder], () => !!liveOf(holder.editor)!.session?.ready)
        // (Was a 500 ms sleep: a refusal would have come by now.)
        await quiet([alice, holder])
        expect(problems()).toEqual([])
        expect(await versioned(holder)).toEqual(['notes/plan.md'])
        // Live, the commenter types again (as suggestions).
        expect(holder.editor.view.editable).toBe(true)
    })
})

describe('Opening a share that may be edited', () => {
    it('creates no file a fence names outside the share: the fence shows empty and read-only, without an error', async () => {
        const { alice, holder } = await sharedWith('edit')
        expect(problems()).toEqual([])
        // `src/App.tsx` is not the share's (its paths are the note and its
        // comments): a contributor once made it in the share's store. Now
        // the block is a window on a file the holder has not got (5b): it
        // is shown empty and read-only, and nothing is written. (Was a
        // 600 ms sleep: any write would have been made and synced.)
        await quiet([alice, holder])
        expect(await shareOf(holder.editor)!.state!.share.log.head('src/App.tsx')).toBeNull()
        expect(await shareOf(holder.editor)!.state!.share.store.exists('src/App.tsx')).toBe(false)
        const block = holder.container.querySelector('.cm-editor[data-fence] .cm-content') as HTMLElement
        expect(block.getAttribute('contenteditable')).toBe('false')
        expect(problems()).toEqual([])
        expect(alice).toBeTruthy()
    })
})
