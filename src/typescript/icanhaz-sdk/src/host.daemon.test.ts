// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The host against a real `icanhazd` (sdk.md, "What tests must show"):
 * no daemon, consent given, denied, revoked mid-session, the daemon
 * killed mid-session, and a page the daemon has not met. The page route:
 * every socket carries an `Origin`, as a browser's does.
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { memoryVfs } from '@joinezco/storage'
import type { EditorHost, TerminalHandle } from '@joinezco/markdown-editor'
// The editor's own module for a terminal block's stored history, by its
// path: it knows nothing of the page, so it loads in Node.
import { parseRecord, terminalHistory } from '@joinezco/markdown-editor/extensions/terminal-history'
import { chooseHost, memoryChoice, pageLink, type ChoiceStore, type Chosen } from './index'
import { brokerRequestScoped, wrpcFilesystem, type Transport } from '@joinezco/icanhaz-web'
import type { DaemonLink } from './link'
import { asPage, ICANHAZD, ORIGIN, startDaemon, type DaemonOptions, type TestDaemon } from '../test-setup/daemon'

let daemon: TestDaemon | null = null
let undo: (() => void) | null = null

beforeAll(() => {
    if (!existsSync(ICANHAZD)) throw new Error(`${ICANHAZD} is not built: run src/scripts/check-icanhaz-sdk.sh, which builds it first`)
})
afterEach(async () => {
    undo?.()
    undo = null
    await daemon?.stop()
    // (A daemon started again in an earlier one's home leaves it to us.)
    if (daemon) rmSync(daemon.dir, { recursive: true, force: true })
    daemon = null
})

/** A daemon, and this process as a page at `ORIGIN`. */
async function withDaemon(options: DaemonOptions): Promise<TestDaemon> {
    daemon = await startDaemon(options)
    undo = asPage()
    return daemon
}

/** The platform's own host, counting how often anything of it is used. */
function platform() {
    const used = { made: 0 }
    const host = (): EditorHost => {
        used.made++
        return { label: 'This browser', fs: memoryVfs({ '/own.md': 'the platform’s\n' }) }
    }
    return { host, used }
}

/** The page's link, asking for the login shell where a page asks for a
 *  sandboxed one, which the daemon refuses: what a terminal does once
 *  granted is tested on the shell there is. */
function loginShell(link: DaemonLink): DaemonLink {
    let transport: Transport | null = null
    return {
        ...link,
        connect: async () => (transport = await link.connect()),
        async grant(kind, reason, options) {
            if (kind !== 'terminal') return link.grant(kind, reason, options)
            const reply = await brokerRequestScoped(transport!, { tag: 'terminal', val: { shell: undefined, jailed: false } }, { when: 'true', allow: 'true' }, reason, undefined)
            if (reply.tag !== 'ok') throw new Error(`no login shell: ${reply.val.tag}`)
            return reply.val.token
        },
    }
}

/** Choose as a page that was told to use icanhaz at `ws`. */
function choose(ws: string, choice: ChoiceStore = memoryChoice('icanhaz'), own = platform(), as: (link: DaemonLink) => DaemonLink = loginShell): Promise<Chosen> {
    return chooseHost({
        platform: own.host,
        daemon: as(pageLink({ ws, probeMs: 5000, asker: ORIGIN })),
        choice,
        platformName: 'this browser',
        restart: () => {},
        daemonOptions: { terminals: true },
    })
}

/** Everything a terminal printed, as text, growing. */
function reading(handle: TerminalHandle) {
    const out = { text: '', exit: null as number | null }
    const decoder = new TextDecoder()
    handle.onOutput((bytes) => (out.text += decoder.decode(bytes, { stream: true })))
    handle.onExit((code) => (out.exit = code))
    return out
}

/** A prose action's answer, whole. */
async function answer(host: EditorHost, text: string): Promise<string> {
    let out = ''
    for await (const event of host.inference!.complete({ messages: [{ role: 'user', content: text }] })) {
        if (event.type === 'text') out += event.text
    }
    return out
}

/** The handle of the one live grant whose line names `kind`. */
function grantHandle(daemon: TestDaemon, kind: string): string {
    const listed = daemon.icanhaz('grants', 'list')
    const line = listed.split('\n').find((each) => new RegExp(`^\\s+[0-9a-f]{16}\\s+${kind}\\b`).test(each))
    if (!line) throw new Error(`no ${kind} grant in:\n${listed}`)
    return line.trim().split(/\s+/)[0]!
}

describe('No daemon', () => {
    it('`auto` lands on the platform’s host for everything; nothing is asked, and the probe is quick', async () => {
        undo = asPage()
        const own = platform()
        // A loopback port nothing listens on.
        const chosen = await chooseHost({
            platform: own.host,
            daemon: pageLink({ ws: 'ws://127.0.0.1:9' }),
            choice: memoryChoice('auto'),
            folder: '/home/ada/notes',
            platformName: 'this browser',
            restart: () => {},
        })
        expect(chosen).toMatchObject({ on: 'platform', why: 'no-daemon' })
        expect(await chosen.host!.fs.readFile('/own.md')).toBe('the platform’s\n')
        expect(chosen.host!.terminal).toBeUndefined()
        expect(chosen.host!.inference).toBeUndefined()
        // A refused connection answers at once: the first paint does not wait.
        expect(chosen.probeMs).toBeLessThan(1000)
    })

    it('told to use icanhaz: no host, and the platform’s is not used behind it', async () => {
        undo = asPage()
        const own = platform()
        const chosen = await choose('ws://127.0.0.1:9', memoryChoice('icanhaz'), own)
        expect(chosen).toMatchObject({ host: null, why: 'unavailable' })
        expect(chosen.detail).toContain('is not answering')
        expect(own.used.made).toBe(0)
    })

    it('an address that is not this computer is refused before a byte goes', async () => {
        undo = asPage()
        const chosen = await choose('ws://example.com:7777')
        expect(chosen).toMatchObject({ host: null, why: 'unavailable' })
        expect(chosen.detail).toContain('not an address on this computer')
    })
})

describe('Consent given', () => {
    it('a file, a terminal and a prose action all go through the daemon, each asked when first used', async () => {
        const d = await withDaemon({ consent: 'auto', hosts: [ORIGIN] })
        writeFileSync(join(d.root, 'hello.md'), '# On the daemon’s disk\n')
        const own = platform()
        const chosen = await choose(d.ws, memoryChoice('icanhaz'), own)
        expect(chosen).toMatchObject({ on: 'icanhaz', why: 'chosen' })
        const host = chosen.host!
        expect(host.label).toBe('icanhaz on this computer')
        expect(host.detail).toContain(`Notes in ${d.root} there`)
        // Only the files were asked for so far, and nothing was remembered.
        const before = d.icanhaz('grants', 'list')
        expect(before).toMatch(/filesystem/)
        expect(before).not.toMatch(/terminal|inference/)

        // A note that is not there is simply not there.
        expect(await host.fs.exists('/missing.md')).toBe(false)
        expect(await host.fs.stat('/missing/deeper.md')).toBeNull()
        // A file read, and a save that lands on the daemon's disk.
        expect(await host.fs.readFile('/hello.md')).toBe('# On the daemon’s disk\n')
        await host.fs.writeFile('/saved.md', 'saved through icanhaz\n')
        expect(readFileSync(join(d.root, 'saved.md'), 'utf8')).toBe('saved through icanhaz\n')

        // A terminal: the daemon's shell, asked for now.
        const shell = await host.terminal!.open({ cols: 80, rows: 24 })
        const out = reading(shell)
        shell.write('echo through-$((40 + 2))\n')
        await expect.poll(() => out.text, { timeout: 30_000 }).toContain('through-42')
        shell.close()
        expect(d.icanhaz('grants', 'list')).toMatch(/terminal \(your login shell\)/)

        // A prose action: the echo model answers with what it was asked.
        expect(await answer(host, 'make this better')).toContain('make this better')
        const after = d.icanhaz('grants', 'list')
        expect(after).toMatch(/inference/)
        // The model's grant carries its budget, as the consent card showed.
        expect(after).toMatch(/tokens so far is below 200000/)

        expect(own.used.made).toBe(0)
        expect(host.state!().status).toBe('ready')

        // No approval was remembered: the daemon kept no pairing for this
        // page (its file is where a remembered approval would be), so
        // nothing exists that a later request could present.
        const pairings = join(d.dir, 'pairings.json')
        expect(existsSync(pairings) ? readFileSync(pairings, 'utf8') : '').not.toContain(ORIGIN)
    })

    it('the glance at where the files are is read-only', async () => {
        const d = await withDaemon({ consent: 'auto', hosts: [ORIGIN] })
        writeFileSync(join(d.root, 'hello.md'), 'there\n')
        const link = pageLink({ ws: d.ws, asker: ORIGIN })
        const transport = await link.connect()
        const look = await link.grant('look', 'see where the files are')
        const files = await wrpcFilesystem(transport, look)
        expect(await files.readFile('/hello.md')).toBe('there\n')
        await expect(files.writeFile('/hello.md', 'changed\n')).rejects.toThrow()
        await expect(files.writeFile('/new.md', 'made\n')).rejects.toThrow()
        expect(readFileSync(join(d.root, 'hello.md'), 'utf8')).toBe('there\n')
        expect(existsSync(join(d.root, 'new.md'))).toBe(false)
        transport.close()
    })
})

describe('A terminal’s history', () => {
    it('is stored through the host’s files and restored from them', async () => {
        const d = await withDaemon({ consent: 'auto', hosts: [ORIGIN] })
        writeFileSync(join(d.root, 'trip.md'), '# Trip\n\n```terminal\n```\n')
        const own = platform()
        const host = (await choose(d.ws, memoryChoice('icanhaz'), own)).host!

        // A terminal block on the daemon's shell prints something.
        const shell = await host.terminal!.open({ cols: 80, rows: 24 })
        const out = reading(shell)
        shell.write('echo kept-$((40 + 2))\n')
        await expect.poll(() => out.text, { timeout: 30_000 }).toContain('kept-42')
        // The icanhaz terminal does not say where its shell is (the daemon
        // chooses directories, not the page): the optional member is left out.
        expect(shell.cwd).toBeUndefined()

        // The block's history, as the editor keeps it (terminal-history.ts):
        // given the editor's filesystem, which on this host is the daemon's.
        let link: string | null = null
        const block = () =>
            terminalHistory({
                fs: () => host.fs,
                note: () => 'trip.md',
                path: () => link,
                name: (path) => ((link = path), true),
                enabled: () => true,
            })
        const first = block()
        expect(first.link()).toBe(true)
        expect(link).toMatch(/^\.terminal\/[a-z0-9]{8}\.log$/)
        expect(await first.save({ cols: 80, rows: 24, cut: false, alt: false, body: out.text })).toBe(true)
        shell.close()
        first.release()

        // The record is a file on the daemon's disk, under the notes, and
        // nowhere of the platform's.
        const stored = parseRecord(readFileSync(join(d.root, link!), 'utf8'))
        expect(stored).toMatchObject({ cols: 80, rows: 24, note: 'trip.md', complete: true })
        expect(stored!.body).toContain('kept-42')
        expect(own.used.made).toBe(0)

        // The note opened again: a new view of the same fence reads the
        // record back through the host, with no directory to return to.
        const restored = await block().load(true)
        expect(restored!.owner).toBe(true)
        expect(restored!.record.body).toContain('kept-42')
        expect(restored!.record.cwd).toBeUndefined()

        // With the daemon gone the record is not to be had, and that is
        // the host's failure, not an empty history from somewhere else.
        await d.kill()
        await expect(host.fs.readFile(link!)).rejects.toMatchObject({ outcome: 'away' })
    })
})

describe('Denied', () => {
    it('no host; the platform’s is not used; the refusal is remembered; "Ask again" asks again', async () => {
        const d = await withDaemon({ consent: 'deny', hosts: [ORIGIN] })
        const own = platform()
        const choice = memoryChoice('icanhaz')
        const chosen = await choose(d.ws, choice, own)
        expect(chosen).toMatchObject({ host: null, on: null, why: 'refused' })
        expect(chosen.detail).toBe(`icanhaz refused the files for ${ORIGIN}: it was declined at the tray`)
        expect(chosen.actions.map((a) => a.label)).toEqual(['Ask again', 'Use this browser directly'])
        expect(own.used.made).toBe(0)
        expect(d.icanhaz('grants', 'list')).not.toMatch(/filesystem/)

        // The next start shows the refusal without asking anyone again.
        const next = await choose(d.ws, choice, own)
        expect(next).toMatchObject({ host: null, why: 'refused' })
        expect(next.detail).toContain('(last time)')

        // "Ask again" is a new request: the same daemon says no again.
        next.actions[0]!.run()
        expect(choice.refused()).toBeNull()
        const again = await choose(d.ws, choice, own)
        expect(again).toMatchObject({ host: null, why: 'refused' })
        expect(again.detail).not.toContain('(last time)')
        expect(own.used.made).toBe(0)
    })

    it('a page the daemon has not met gets no prompt and no grant, and is told where approval is given', async () => {
        // Auto consent would approve anything that reached it: the host
        // list stops this page before consent.
        const d = await withDaemon({ consent: 'auto', hosts: ['http://another.example'] })
        const chosen = await choose(d.ws)
        expect(chosen).toMatchObject({ host: null, why: 'refused' })
        expect(chosen.detail).toContain(`In the tray, under Hosts, approve ${ORIGIN}`)
        expect(chosen.detail).toContain('any program on this computer that claims it')
        expect(d.icanhaz('grants', 'list')).not.toMatch(/filesystem/)
    })
})

describe('A terminal', () => {
    // A page asks for a sandboxed shell and the daemon has no sandbox.
    it('is refused with the reason, under a daemon that approves everything, and no grant is held', async () => {
        const d = await withDaemon({ consent: 'auto', hosts: [ORIGIN] })
        const host = (await choose(d.ws, memoryChoice('icanhaz'), platform(), (link) => link)).host!
        await expect(host.terminal!.open({ cols: 80, rows: 24 })).rejects.toMatchObject({
            outcome: 'lacking',
            message: expect.stringContaining('no sandbox to run a shell in'),
        })
        expect(d.icanhaz('grants', 'list')).not.toMatch(/terminal/)
    })
})

describe('Revoked mid-session', () => {
    it('the next file call is refused and said; a terminal ends and says so; the model is asked for again', async () => {
        const d = await withDaemon({ consent: 'auto', hosts: [ORIGIN] })
        const own = platform()
        const host = (await choose(d.ws, memoryChoice('icanhaz'), own)).host!
        await host.fs.writeFile('/note.md', 'before\n')
        const heard: string[] = []
        host.subscribe!(() => heard.push(host.state!().status))

        // A terminal is running when its grant is revoked at the daemon.
        const shell = await host.terminal!.open({ cols: 80, rows: 24 })
        const out = reading(shell)
        shell.write('echo started\n')
        await expect.poll(() => out.text, { timeout: 30_000 }).toContain('started')
        d.icanhaz('grants', 'revoke', grantHandle(d, 'terminal'))
        // The daemon ends the session's output as a shell's exit would:
        // the block is told it ended (it cannot be told why).
        await expect.poll(() => out.exit, { timeout: 30_000 }).not.toBeNull()
        // The next block finds its grant refused and says so; the one
        // after is a new request (which this daemon approves).
        await expect(host.terminal!.open({ cols: 80, rows: 24 })).rejects.toMatchObject({ outcome: 'refused' })
        const next = await host.terminal!.open({ cols: 80, rows: 24 })
        next.close()

        // The files' grant is revoked: the next save fails, says why, and
        // nothing was written by any other way.
        d.icanhaz('grants', 'revoke', grantHandle(d, 'filesystem'))
        // Asking whether the note is there is refused too: a revocation
        // is not read as "the notes were deleted".
        await expect(host.fs.exists('/note.md')).rejects.toMatchObject({ outcome: 'refused' })
        await expect(host.fs.stat('/note.md')).rejects.toMatchObject({ outcome: 'refused' })
        await expect(host.fs.writeFile('/note.md', 'after\n')).rejects.toMatchObject({ outcome: 'refused' })
        expect(host.state!()).toMatchObject({ status: 'refused' })
        expect(host.state!().detail).toContain('no longer good')
        expect(heard).toEqual(['refused'])
        expect(readFileSync(join(d.root, 'note.md'), 'utf8')).toBe('before\n')
        expect(own.used.made).toBe(0)

        // The model: an answer, then its grant revoked, then the next
        // action is a new request (which this daemon approves).
        expect(await answer(host, 'first')).toContain('first')
        d.icanhaz('grants', 'revoke', grantHandle(d, 'inference'))
        await expect(answer(host, 'second')).rejects.toMatchObject({ outcome: 'refused' })
        expect(await answer(host, 'third')).toContain('third')
    })
})

describe('The daemon killed mid-session', () => {
    it('files, a terminal and the model all stop and say so; it stays so when the daemon is back', async () => {
        const d = await withDaemon({ consent: 'auto', hosts: [ORIGIN] })
        const own = platform()
        const host = (await choose(d.ws, memoryChoice('icanhaz'), own)).host!
        await host.fs.writeFile('/note.md', 'before\n')
        const shell = await host.terminal!.open({ cols: 80, rows: 24 })
        const out = reading(shell)
        shell.write('echo started\n')
        await expect.poll(() => out.text, { timeout: 30_000 }).toContain('started')
        expect(await answer(host, 'first')).toContain('first')

        await d.kill()

        // The shell was the daemon's child: the block is told it ended.
        await expect.poll(() => out.exit, { timeout: 30_000 }).not.toBeNull()
        expect(out.text).toContain('[the host ended this terminal')
        await expect(host.fs.writeFile('/note.md', 'after\n')).rejects.toMatchObject({ outcome: 'away' })
        expect(host.state!().status).toBe('away')
        await expect(answer(host, 'second')).rejects.toMatchObject({ outcome: 'away' })
        await expect(host.terminal!.open({ cols: 80, rows: 24 })).rejects.toMatchObject({ outcome: 'away' })
        expect(own.used.made).toBe(0)
        expect(host.actions!().map((a) => a.label)).toEqual(['Choose the host again', 'Use this browser directly'])

        // The daemon is back, where it stood (the same home, the same
        // port): the page's socket would open again by itself. The host
        // stays away, and its calls still fail: nothing is mended behind
        // the editor.
        daemon = await startDaemon({ consent: 'auto', hosts: [ORIGIN], dir: d.dir, port: d.port })
        await expect(host.fs.readFile('/note.md')).rejects.toThrow()
        expect(host.state!().status).toBe('away')
        expect(readFileSync(join(d.root, 'note.md'), 'utf8')).toBe('before\n')
        expect(own.used.made).toBe(0)
    })

    it('started again with nothing asked between: the page’s grant did not outlive it, and that is said', async () => {
        const d = await withDaemon({ consent: 'auto', hosts: [ORIGIN] })
        const own = platform()
        const host = (await choose(d.ws, memoryChoice('icanhaz'), own)).host!
        await host.fs.writeFile('/note.md', 'before\n')
        await d.kill()
        daemon = await startDaemon({ consent: 'auto', hosts: [ORIGIN], dir: d.dir, port: d.port })
        // The socket opens again by itself; the new daemon never issued
        // this page's grant. Not ready, and not quietly: the save fails
        // and the host says the grant is no good.
        await expect(host.fs.writeFile('/note.md', 'after\n')).rejects.toMatchObject({ outcome: 'refused' })
        expect(host.state!()).toMatchObject({ status: 'refused' })
        expect(host.state!().detail).toContain('no longer good')
        expect(readFileSync(join(d.root, 'note.md'), 'utf8')).toBe('before\n')
        expect(own.used.made).toBe(0)
    })
})
