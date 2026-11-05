// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach } from 'vitest'
import { userEvent } from 'vitest/browser'
import { memoryNetwork, memoryVfs, type Transport, type VfsInterface } from '@joinezco/storage'
import { Vault, deviceKey, newNoteId, type DeviceKey } from '@joinezco/vault'
import { createEditor, type MarkdownEditor, type MarkdownEditorOptions } from '../../lib/editor'
import { shareOf } from '../../lib/editor/live/share'
import { liveOf } from '../../lib/editor/live/live'
import { testingOf } from '../../lib/editor/testing'
import { reservingBrowser } from '../../lib/editor/keys'
import { createTestContainer, frames, getMarkdownContent, waitFor } from '../utils'
import { after } from '../fixtures/live-edits'

/**
 * People sharing a note (`src/lib/editor/live/*.test.ts`): each a vault, a
 * device key, a transport on one memory network, an editor with sharing and
 * live mode; the note Alice shares, the way the others join, and waits for
 * live sessions to settle.
 */

export interface Person {
    name: string
    device: DeviceKey
    transport: Transport
    vault: Vault
    stores: Map<string, VfsInterface>
    editor: MarkdownEditor
    container: HTMLElement
}

/** The harness for a test file (its `afterEach` tears everyone down). */
export function harnessFor(options: { width?: string; height?: string } = {}) {
    const NOTE = ['---', 'id: plan-1', '---', '', '# Plan', '', 'First paragraph.', '', 'Second paragraph.'].join('\n')


    let network = memoryNetwork()
    const people: Person[] = []
    afterEach(() => {
        for (const person of people.splice(0)) {
            liveOf(person.editor)?.session?.destroy()
            shareOf(person.editor)?.close()
            person.editor.destroy()
            person.container.remove()
            person.transport.close()
            person.vault.close()
        }
        network = memoryNetwork()
    })

    /** Someone with a vault (holding `files`), a device key, a transport on the
     *  network, and an editor on `path` with sharing and live mode (and
     *  `extra` options over the harness'). */
    async function person(name: string, files: Record<string, string> = {}, path = 'notes/plan.md', extra: Partial<MarkdownEditorOptions> = {}): Promise<Person> {
        const device = deviceKey()
        const transport = network.transport(device.id)
        const vault = await Vault.open(memoryVfs(files), { versions: { signer: device.signer } })
        const stores = new Map<string, VfsInterface>()
        const store = (id: string) => {
            if (!stores.has(id)) stores.set(id, memoryVfs())
            return stores.get(id)!
        }
        const container = createTestContainer(`live-${name}`)
        if (options.width) container.style.width = options.width
        if (options.height) container.style.height = options.height
        const editor = createEditor({
            element: container,
            fs: { fs: vault.fs, filepath: files[path] !== undefined ? path : undefined, autoSave: true },
            versions: vault.versions,
            links: { resolver: vault.links },
            frontMatter: { assignId: () => newNoteId() },
            share: { vault, store, device, transport },
            live: { pause: 50, heartbeat: 400 },
            ...extra,
        }) as MarkdownEditor
        const made = { name, device, transport, vault, stores, editor, container }
        people.push(made)
        await frames(3)
        if (files[path] !== undefined) await waitFor(() => getMarkdownContent(editor).includes('Plan'), 3000)
        return made
    }

    const text = (p: Person) => getMarkdownContent(p.editor)

    /** Alice shares the plan (`note`, the harness' own by default) with
     *  `rights` (her vault holding `files` too), Bob (and others) join by
     *  the link. */
    async function shared(rights: 'read' | 'comment' | 'edit' = 'edit', note: string = NOTE, files: Record<string, string> = {}) {
        const alice = await person('alice', { ...files, 'notes/plan.md': note })
        const link = await shareOf(alice.editor)!.make({ scope: 'note', rights })
        return { alice, link }
    }

    /** `name` joins by `link`, once the note (`arrived`: a text of it) is in. */
    async function join(name: string, link: string, arrived = 'First paragraph.'): Promise<Person> {
        const someone = await person(name)
        await shareOf(someone.editor)!.open(link)
        await waitFor(() => text(someone).includes(arrived), 5000)
        return someone
    }

    /** Everyone's live session flushed and settled, until `condition`. */
    async function until(everyone: Person[], condition: () => boolean, timeout = 6000): Promise<void> {
        await waitFor(async () => {
            for (const p of everyone) {
                const session = liveOf(p.editor)?.session
                if (session) {
                    await session.flush()
                    await session.settled()
                }
            }
            return condition()
        }, timeout, 20)
    }

    /**
     * Until everyone is quiet: each editor idle (`whenIdle`: no typing
     * waiting for its pause, nothing being signed or applied, no save, no
     * caret waiting to be sent, no fence file waiting), the live ones
     * holding as many changes, and a frame later idle still (the memory
     * network's `MessageChannel` delivers what was posted before as tasks:
     * whatever was on its way has arrived and been taken in). The wait
     * before asserting that something did *not* reach someone: it stands
     * for the fixed sleeps these suites used to take there. Acts on
     * nothing (unlike `until`, it flushes no session).
     */
    async function quiet(everyone: Person[], timeout = 6000): Promise<void> {
        const t0 = Date.now()
        const left = () => Math.max(500, timeout - (Date.now() - t0))
        for (let round = 0; round < 2; round++) {
            // (The share's file sync is not waited on: `replication.idle()`
            // never resolves while live (the heartbeat keeps an exchange
            // due), and `syncAll()` did not resolve either here (an exchange
            // with some session never ends; not looked into). Storage
            // exposes no "no exchange running" to wait on: TODO, a hook
            // there, so a check that a *file* did not reach a peer has a
            // barrier of its own; until then the editors' idle and the
            // changes in step stand for it.)
            for (const p of everyone) await testingOf(p.editor)!.whenIdle({ timeout: left() })
            await waitFor(() => {
                const counts = everyone.map((p) => testingOf(p.editor)!.state().live).filter((l) => l?.on).map((l) => l!.changes)
                return counts.every((n) => n === counts[0])
            }, left(), 20)
            await frames(2)
        }
    }

    /**
     * Until `p`'s live session has beaten `n` heartbeats more than now: a
     * window (the liveness window, presence's forgetting) waited out by
     * counting the heartbeats that make it, never by the clock.
     */
    async function beats(p: Person, n: number, timeout = 10_000): Promise<void> {
        const session = () => liveOf(p.editor)!.session! as unknown as { beats: number }
        const from = session().beats
        await waitFor(() => session().beats >= from + n, timeout, 20)
    }

    /** The palette's command `name`: ⇧⌘P in `p`'s editor, the name, Enter. */
    async function palette(p: Person, name: string): Promise<void> {
        p.editor.commands.focus()
        await frames()
        // The commands key per engine (⌥⌘P where the browser keeps ⇧⌘P).
        await userEvent.keyboard(reservingBrowser() ? '{Control>}{Alt>}p{/Alt}{/Control}' : '{Control>}{Shift>}p{/Shift}{/Control}')
        const input = p.container.querySelector('.cm-toolbar-input') as HTMLInputElement
        await waitFor(() => document.activeElement === input, 2000)
        await userEvent.keyboard(name)
        await waitFor(() => [...p.container.querySelectorAll('.cm-search-results *')].some((row) => row.textContent?.includes(name)), 2000)
        await userEvent.keyboard('{Enter}')
    }

    const insert = (p: Person, words: string, at: string) => p.editor.view.dispatch(p.editor.state.tr.insertText(words, after(p.editor, at)))


    return { NOTE, person, shared, join, until, quiet, beats, insert, palette, text }
}
