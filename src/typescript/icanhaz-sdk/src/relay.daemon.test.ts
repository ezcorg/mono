// SPDX-License-Identifier: AGPL-3.0-only
/**
 * eznote's own path against a real `icanhazd` (sdk.md, "Tests"): the
 * chooser under `auto` with the notes' folder, the daemon's host over the
 * relay's transport, and the Rust link itself (`test-setup/relay.ts`), on
 * the daemon's Unix socket as the application `eznote`.
 */
import { createServer, type Server, type Socket } from 'node:net'
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { memoryVfs } from '@joinezco/storage'
import type { EditorHost, TerminalHandle } from '@joinezco/markdown-editor'
import { chooseHost, memoryChoice, type ChoiceStore, type Chosen } from './index'
import { ICANHAZD, startDaemon, type TestDaemon } from '../test-setup/daemon'
import { LINK, startRelay, type Relay } from '../test-setup/relay'

let daemon: TestDaemon | null = null
let relay: Relay | null = null
let mute: Server | null = null
/** The connections the mute socket accepted, ended with the test. */
const held = new Set<Socket>()

beforeAll(() => {
    for (const built of [ICANHAZD, LINK]) if (!existsSync(built)) throw new Error(`${built} is not built: run src/scripts/check-icanhaz-sdk.sh, which builds it first`)
})
afterEach(async () => {
    relay?.stop()
    relay = null
    for (const socket of held) socket.destroy()
    held.clear()
    await new Promise<void>((resolve) => (mute ? mute.close(() => resolve()) : resolve()))
    mute = null
    await daemon?.stop()
    if (daemon) rmSync(daemon.dir, { recursive: true, force: true })
    daemon = null
})

/** The platform's own host, counting how often anything of it is used. */
function platform() {
    const used = { made: 0 }
    return {
        used,
        host: (): EditorHost => {
            used.made++
            return { label: 'This computer', fs: memoryVfs({ '/own.md': 'this computer’s\n' }) }
        },
    }
}

/** A daemon, the notes' folder (under its root, or beside it), and eznote. */
async function setup(consent: 'auto' | 'deny', served: boolean, readOnly = false) {
    daemon = await startDaemon({ consent })
    const notes = served ? join(daemon.root, 'notes') : join(daemon.dir, 'notes-elsewhere')
    mkdirSync(notes, { recursive: true })
    writeFileSync(join(notes, 'trip.md'), '# Trip\n')
    relay = startRelay(daemon.dir, join(daemon.dir, 'eznote-keys'), { vault: notes, readOnly })
    return { d: daemon, notes, eznote: relay }
}

/** Choose as eznote does: `auto` unless told, the notes' folder given. */
function choose(link: Relay, notes: string, own = platform(), choice: ChoiceStore = memoryChoice('auto'), over: { terminals?: boolean; readOnly?: boolean } = {}): Promise<Chosen> {
    return chooseHost({
        platform: own.host,
        daemon: link.link,
        choice,
        fallback: 'auto',
        folder: notes,
        platformName: 'this computer',
        restart: () => {},
        daemonOptions: { terminals: over.terminals ?? true, readOnly: over.readOnly, lasting: 'until you revoke it' },
    })
}

/** How many live grants of `kind` a listing shows (one line each, by its handle). */
const holds = (listing: string, kind: string) => listing.split('\n').filter((line) => new RegExp(`^\\s+[0-9a-f]{16}\\s+${kind}\\b`).test(line)).length

function reading(handle: TerminalHandle) {
    const out = { text: '', exit: null as number | null }
    const decoder = new TextDecoder()
    handle.onOutput((bytes) => (out.text += decoder.decode(bytes, { stream: true })))
    handle.onExit((code) => (out.exit = code))
    return out
}

async function answer(host: EditorHost, text: string): Promise<string> {
    let out = ''
    for await (const event of host.inference!.complete({ messages: [{ role: 'user', content: text }] })) {
        if (event.type === 'text') out += event.text
    }
    return out
}

describe('eznote under `auto`, on its own path', () => {
    it('a daemon that serves the notes: files, a terminal and the model through it, as the application', async () => {
        const { d, notes, eznote } = await setup('auto', true)
        const own = platform()
        const chosen = await choose(eznote, notes, own)
        expect(chosen).toMatchObject({ on: 'icanhaz', why: 'chosen' })
        const host = chosen.host!
        // The page asks for its notes and names no folder: the Rust side
        // looked at the daemon's root (and remembers it beside the key),
        // then asked for the launch's folder under it.
        expect(eznote.asked).toEqual(['files'])
        expect(readFileSync(join(d.dir, 'eznote-keys', 'daemon.root'), 'utf8')).toBe(d.root)
        expect(host.detail).toContain(`Notes in ${notes} there`)
        // The daemon knows eznote as an application, holding one grant
        // over the folder (the glance was given back).
        expect(d.icanhaz('applications', 'list')).toMatch(/^eznote\s/m)
        const grants = d.icanhaz('grants', 'list')
        expect(grants).toMatch(/eznote \(application\)\n\s+editor/)
        expect(holds(grants, 'filesystem')).toBe(1)
        expect(grants).toContain('until revoked')

        // The same files as the folder on this disk.
        expect(await host.fs.readFile('/trip.md')).toBe('# Trip\n')
        await host.fs.writeFile('/saved.md', 'saved through the relay\n')
        expect(readFileSync(join(notes, 'saved.md'), 'utf8')).toBe('saved through the relay\n')

        const shell = await host.terminal!.open({ cols: 80, rows: 24 })
        const out = reading(shell)
        shell.write('echo relayed-$((40 + 2))\n')
        await expect.poll(() => out.text, { timeout: 30_000 }).toContain('relayed-42')
        shell.close()
        expect(await answer(host, 'make this better')).toContain('make this better')
        expect(own.used.made).toBe(0)

        // A later start asks nothing: the grant is held, the root remembered.
        const store = memoryChoice('auto')
        store.setRoot(d.root)
        const later = startRelay(d.dir, join(d.dir, 'eznote-keys'), { vault: notes })
        try {
            const again = await choose(later, notes, own, store)
            expect(again.on).toBe('icanhaz')
            expect(later.asked).toEqual(['files'])
            expect(holds(d.icanhaz('grants', 'list'), 'filesystem')).toBe(1)
        } finally {
            later.stop()
        }
    })

    it('a daemon rooted elsewhere is passed over: this computer, said, and only a read-only glance at its root kept', async () => {
        const { d, notes, eznote } = await setup('auto', false)
        const own = platform()
        const chosen = await choose(eznote, notes, own)
        expect(chosen).toMatchObject({ on: 'platform', why: 'lacking' })
        expect(chosen.detail).toBe(`icanhaz on this computer serves ${d.root}, not your notes in ${notes}: start it with its root at or above that folder`)
        expect(eznote.asked).toEqual(['files'])
        expect(own.used.made).toBe(1)
        // The glance is kept while the daemon lacks the notes, so the
        // next start can ask where it is rooted now without a question
        // at the tray: one grant, held on eznote's Rust side (the page
        // is never handed it; that it only reads is the Rust test's).
        expect(holds(d.icanhaz('grants', 'list'), 'filesystem')).toBe(1)
    })

    it('that daemon started again with its root above the notes is found at the next start, nothing pressed', async () => {
        // (Final pass 1, the maintainer's own path.) The same daemon
        // home, the same key, what eznote remembered: only the root moved.
        const first = await startDaemon({ consent: 'auto' })
        daemon = first
        const elsewhere = first.root
        const notes = join(first.dir, 'Documents', 'eznote')
        mkdirSync(notes, { recursive: true })
        writeFileSync(join(notes, 'trip.md'), '# Trip\n')
        const keys = join(first.dir, 'eznote-keys')
        relay = startRelay(first.dir, keys, { vault: notes })
        const choice = memoryChoice('auto')
        expect(await choose(relay, notes, platform(), choice)).toMatchObject({ on: 'platform', why: 'lacking' })
        expect(choice.root()).toBe(elsewhere)
        relay.stop()
        await first.kill()

        daemon = await startDaemon({ consent: 'auto', dir: first.dir, root: join(first.dir, 'Documents') })
        relay = startRelay(first.dir, keys, { vault: notes })
        const own = platform()
        const chosen = await choose(relay, notes, own, choice)
        expect(chosen).toMatchObject({ on: 'icanhaz', why: 'chosen' })
        expect(await chosen.host!.fs.readFile('/trip.md')).toBe('# Trip\n')
        expect(own.used.made).toBe(0)
        // The glance is given back now: the notes' folder alone is held.
        expect(holds(daemon.icanhaz('grants', 'list'), 'filesystem')).toBe(1)
        await chosen.host!.fs.writeFile('/saved.md', 'through the daemon\n')
        expect(readFileSync(join(notes, 'saved.md'), 'utf8')).toBe('through the daemon\n')
    })

    it('a window that only reads asks for no more than reading', async () => {
        const { notes, eznote } = await setup('auto', true, true)
        const chosen = await choose(eznote, notes, platform(), memoryChoice('auto'), { terminals: false, readOnly: true })
        const host = chosen.host!
        expect(await host.fs.readFile('/trip.md')).toBe('# Trip\n')
        // What was granted does not write: the daemon refuses, whatever
        // the window tries.
        await expect(host.fs.writeFile('/trip.md', 'changed\n')).rejects.toThrow()
        expect(readFileSync(join(notes, 'trip.md'), 'utf8')).toBe('# Trip\n')
    })

    it('the page names no folder and no kind of files: a script in it asks for nothing but a terminal or the model', async () => {
        // (HF7.) The link's page-facing questions are `files` (the
        // launch's own folder) and `grant` of a terminal or the model.
        const { eznote } = await setup('auto', true)
        await eznote.link.connect()
        for (const kind of ['files', 'look'] as const) {
            await expect(eznote.link.grant(kind, 'whatever a script says')).rejects.toMatchObject({ outcome: 'refused' })
        }
    })

    it('refused at the tray: no host, and this computer is not used behind it', async () => {
        const { notes, eznote } = await setup('deny', true)
        const own = platform()
        const choice = memoryChoice('auto')
        const chosen = await choose(eznote, notes, own, choice)
        expect(chosen).toMatchObject({ host: null, why: 'refused' })
        expect(chosen.detail).toBe('icanhaz refused eznote: registering it was declined at the tray')
        expect(own.used.made).toBe(0)
        expect(choice.refused()).toBe(chosen.detail)
    })

    it('a daemon that accepts and never answers: found and not waited for, and no host (it is there)', async () => {
        // A daemon ran here once (its identity is beside its socket);
        // what now holds the socket accepts and says nothing.
        const { d, notes, eznote } = await setup('auto', true)
        await d.kill()
        const socket = join(d.dir, 'icanhazd.sock')
        rmSync(socket, { force: true })
        mute = createServer((socket) => void held.add(socket))
        await new Promise<void>((resolve) => mute!.listen(socket, resolve))
        chmodSync(socket, 0o600)
        const own = platform()
        const started = Date.now()
        const chosen = await choose(eznote, notes, own)
        expect(chosen).toMatchObject({ host: null, why: 'unavailable' })
        expect(chosen.detail).toContain('icanhaz stopped answering at this start')
        expect(chosen.actions.map((a) => a.label)).toEqual(['Try again', 'Use this computer directly'])
        // The upgrade's own bound, not a wait for ever; and this computer
        // is not used behind a daemon that is there.
        expect(Date.now() - started).toBeLessThan(20_000)
        expect(own.used.made).toBe(0)
    })
})

describe('Revoked or killed under an eznote window', () => {
    /** The handle of the one live grant whose line names `kind`. */
    const handleOf = (d: TestDaemon, kind: string) => {
        const line = d.icanhaz('grants', 'list').split('\n').find((each) => new RegExp(`^\\s+[0-9a-f]{16}\\s+${kind}\\b`).test(each))
        if (!line) throw new Error(`no ${kind} grant`)
        return line.trim().split(/\s+/)[0]!
    }

    it('the files revoked at the tray: refused, said, remembered for the next start', async () => {
        const { d, notes, eznote } = await setup('auto', true)
        const own = platform()
        const choice = memoryChoice('auto')
        const host = (await choose(eznote, notes, own, choice)).host!
        await host.fs.writeFile('/note.md', 'before\n')
        d.icanhaz('grants', 'revoke', handleOf(d, 'filesystem'))
        await expect(host.fs.writeFile('/note.md', 'after\n')).rejects.toMatchObject({ outcome: 'refused' })
        expect(host.state!().status).toBe('refused')
        expect(readFileSync(join(notes, 'note.md'), 'utf8')).toBe('before\n')
        // The tray quit, eznote started again: the refusal, not this
        // computer's files and shell.
        expect(choice.refused()).toContain('no longer good')
        await d.kill()
        const next = startRelay(d.dir, join(d.dir, 'eznote-keys'), { vault: notes })
        try {
            expect(await choose(next, notes, own, choice)).toMatchObject({ host: null, why: 'refused' })
        } finally {
            next.stop()
        }
        expect(own.used.made).toBe(0)
    })

    it('the daemon killed: away, a running terminal told, nothing else steps in', async () => {
        const { d, notes, eznote } = await setup('auto', true)
        const own = platform()
        const host = (await choose(eznote, notes, own)).host!
        const shell = await host.terminal!.open({ cols: 80, rows: 24 })
        const out = reading(shell)
        shell.write('echo started\n')
        await expect.poll(() => out.text, { timeout: 30_000 }).toContain('started')
        await d.kill()
        await expect.poll(() => out.exit, { timeout: 30_000 }).not.toBeNull()
        expect(out.text).toContain('[the host ended this terminal')
        await expect(host.fs.writeFile('/note.md', 'after\n')).rejects.toMatchObject({ outcome: 'away' })
        expect(host.state!().status).toBe('away')
        expect(own.used.made).toBe(0)
    })
})

describe('The daemon stopped and started again under an eznote window', () => {
    it('the host is away from then on, and says so, though the daemon is there and the grant is good', async () => {
        const { d, notes, eznote } = await setup('auto', true)
        const own = platform()
        const host = (await choose(eznote, notes, own)).host!
        await host.fs.writeFile('/note.md', 'before\n')
        const heard: string[] = []
        host.subscribe!(() => heard.push(host.state!().status))

        // Stopped and started again in the same home, with nothing asked
        // of it between: the socket is the same path, the application and
        // its grant are known to the new daemon.
        await d.kill()
        daemon = await startDaemon({ consent: 'auto', dir: d.dir })
        expect(holds(daemon.icanhaz('grants', 'list'), 'filesystem')).toBe(1)

        // The first save finds out, and says the connection ended.
        await expect(host.fs.writeFile('/note.md', 'after\n')).rejects.toMatchObject({ outcome: 'away' })
        expect(host.state!().status).toBe('away')
        expect(host.state!().detail).toContain('its connection to icanhaz ended')
        expect(heard).toEqual(['away'])
        expect(readFileSync(join(notes, 'note.md'), 'utf8')).toBe('before\n')

        // For good in this window: later calls, a terminal, the model.
        await expect(host.fs.readFile('/note.md')).rejects.toMatchObject({ outcome: 'away' })
        await expect(host.terminal!.open({ cols: 80, rows: 24 })).rejects.toMatchObject({ outcome: 'away' })
        await expect(answer(host, 'anything')).rejects.toMatchObject({ outcome: 'away' })
        expect(host.state!().status).toBe('away')
        expect(own.used.made).toBe(0)

        // The window started again ("Choose the host again"): a new
        // connection, the same notes, nothing asked.
        const again = startRelay(d.dir, join(d.dir, 'eznote-keys'), { vault: notes })
        try {
            const store = memoryChoice('auto')
            store.setRoot(d.root)
            const next = (await choose(again, notes, own, store)).host!
            expect(await next.fs.readFile('/note.md')).toBe('before\n')
            expect(again.asked).toEqual(['files'])
        } finally {
            again.stop()
        }
    })
})
