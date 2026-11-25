// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The page's pin against a real `icanhazd` (host review 24, HF10): the
 * daemon's own certificate proves it, another daemon on the remembered
 * port is found and not used, and nothing is asked of it.
 */
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { memoryVfs } from '@joinezco/storage'
import type { EditorHost } from '@joinezco/markdown-editor'
import { chooseHost, memoryChoice, pageLink, type Chosen, type DaemonPin } from './index'
import { asPage, ICANHAZD, ORIGIN, startDaemon, type TestDaemon } from '../test-setup/daemon'

const daemons: TestDaemon[] = []
let undo: (() => void) | null = null

beforeAll(() => {
    if (!existsSync(ICANHAZD)) throw new Error(`${ICANHAZD} is not built: run src/scripts/check-icanhaz-sdk.sh, which builds it first`)
})
afterEach(async () => {
    undo?.()
    undo = null
    for (const daemon of daemons.splice(0)) {
        await daemon.stop()
        rmSync(daemon.dir, { recursive: true, force: true })
    }
})

function memory(): DaemonPin & { kept: string | null } {
    const pin = { kept: null as string | null, get: () => pin.kept, set: (identity: string) => void (pin.kept = identity) }
    return pin
}

/** Choose as a page told to use icanhaz at `ws`, remembering in `pin`. */
function choose(ws: string, pin: DaemonPin, used = { made: 0 }): Promise<Chosen> {
    return chooseHost({
        platform: (): EditorHost => {
            used.made++
            return { label: 'This browser', fs: memoryVfs({}) }
        },
        daemon: pageLink({ ws, probeMs: 5000, asker: ORIGIN, pin }),
        choice: memoryChoice('icanhaz'),
        platformName: 'this browser',
        restart: () => {},
    })
}

describe('A page that remembered a daemon', () => {
    it('remembers the first one once its certificate proved its key, and uses it again', async () => {
        const d = await startDaemon({ consent: 'auto', hosts: [ORIGIN] })
        daemons.push(d)
        undo = asPage()
        const pin = memory()
        const chosen = await choose(d.ws, pin)
        expect(chosen).toMatchObject({ on: 'icanhaz', why: 'chosen' })
        // What was proved and remembered is the identity the daemon wrote
        // beside its socket.
        expect(pin.kept).toMatch(/^[A-Za-z0-9_-]{43}$/)
        expect(readFileSync(join(d.dir, 'identity.pub'), 'utf8')).toContain(pin.kept!)
        await chosen.host!.fs.writeFile('/note.md', 'kept\n')
        expect((await choose(d.ws, pin)).on).toBe('icanhaz')
    })

    it('is told which daemon it would be approved at, and says which one it is on', async () => {
        // A tray that has not met the page: the refusal says where to
        // approve it, and names the daemon answering (its claim).
        const strict = await startDaemon({ consent: 'auto', hosts: ['http://elsewhere.example'] })
        daemons.push(strict)
        undo = asPage()
        const identity = readFileSync(join(strict.dir, 'identity.pub'), 'utf8').match(/[A-Za-z0-9_-]{43}/)![0]
        const pin = memory()
        const refused = await choose(strict.ws, pin)
        expect(refused).toMatchObject({ host: null, why: 'refused' })
        expect(refused.detail).toContain(`under Hosts, approve ${ORIGIN}`)
        expect(refused.detail).toContain(`(the daemon answering there says it is ${identity.slice(0, 12)}…)`)
        // A claim is not remembered.
        expect(pin.kept).toBeNull()
        undo()

        const d = await startDaemon({ consent: 'auto', hosts: [ORIGIN] })
        daemons.push(d)
        undo = asPage()
        const chosen = await choose(d.ws, pin)
        expect(chosen.host!.detail).toContain(`there (the daemon ${pin.kept!.slice(0, 12)}…)`)
    })

    it('does not use another daemon that holds the remembered port, and asks nothing of it', async () => {
        const first = await startDaemon({ consent: 'auto', hosts: [ORIGIN] })
        daemons.push(first)
        undo = asPage()
        const pin = memory()
        expect((await choose(first.ws, pin)).on).toBe('icanhaz')
        const met = pin.kept!
        await first.kill()

        // The tray is down; another daemon (another key) takes its port.
        const other = await startDaemon({ consent: 'auto', hosts: [ORIGIN], port: first.port })
        daemons.push(other)
        const used = { made: 0 }
        const chosen = await choose(other.ws, pin, used)
        expect(chosen).toMatchObject({ host: null, why: 'unavailable' })
        expect(chosen.detail).toContain('is not the daemon this page first met there')
        expect(chosen.detail).toContain(`${met.slice(0, 12)}…`)
        // Not handed the page's notes, nor a request to grant anything;
        // the browser's own host is not used behind it; the pin stands.
        expect(other.icanhaz('grants', 'list')).not.toMatch(/filesystem/)
        expect(existsSync(join(other.root, 'note.md'))).toBe(false)
        expect(used.made).toBe(0)
        expect(pin.kept).toBe(met)
    })
})
