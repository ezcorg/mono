// SPDX-License-Identifier: AGPL-3.0-only
import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * The editor's `terminal` option as eznote gives it: what it asks of the
 * Tauri side for the terminal history's working directory (`hostCwd` in,
 * `cwd()` out). The Tauri side is a stand-in here; the real one is held by
 * the Rust tests (`start_dir`, `cwd_of`) and seen by hand in the app.
 */
const calls: { name: string; args: Record<string, unknown> }[] = []
let answers: Record<string, unknown> = {}
vi.mock('@tauri-apps/api/core', () => ({
    Channel: class<T> {
        constructor(public onmessage: (message: T) => void) {}
    },
    invoke: (name: string, args: Record<string, unknown>) => {
        calls.push({ name, args })
        return Promise.resolve(answers[name])
    },
}))

const { tauriTerminal } = await import('./terminal')
const named = (name: string) => calls.filter((call) => call.name === name)

describe('eznote\'s terminal host and the working directory', () => {
    beforeEach(() => {
        calls.length = 0
        answers = { 'plugin:terminal|open': 7 }
    })

    it('opens a shell in the note\'s folder of the vault, and hands a restored directory on as it is, with the vault to confine it', async () => {
        const host = tauriTerminal('/home/theo/Documents/eznote')
        await host.open({ cols: 96, rows: 16, cwd: '/api' })
        expect(named('plugin:terminal|open')[0].args).toMatchObject({ cols: 96, rows: 16, cwd: '/home/theo/Documents/eznote/api', vault: '/home/theo/Documents/eznote' })
        expect('hostCwd' in named('plugin:terminal|open')[0].args).toBe(false)
        // A restored one: absolute already, never joined to the vault's folder.
        await host.open({ cols: 96, rows: 16, cwd: '/', hostCwd: '/home/theo/src/api' })
        expect(named('plugin:terminal|open')[1].args).toMatchObject({ cwd: '/home/theo/Documents/eznote', hostCwd: '/home/theo/src/api', vault: '/home/theo/Documents/eznote' })
    })

    it('asks the Tauri side where its shell is, by the session\'s id, and says nothing once the shell has exited', async () => {
        const host = tauriTerminal('/home/theo/Documents/eznote')
        const handle = await host.open({ cols: 96, rows: 16, cwd: '/' })
        answers['plugin:terminal|cwd'] = '/home/theo/src/api'
        expect(await handle.cwd!()).toBe('/home/theo/src/api')
        expect(named('plugin:terminal|cwd')[0].args).toEqual({ id: 7 })
        // The platform cannot say: nothing, not an error.
        answers['plugin:terminal|cwd'] = null
        expect(await handle.cwd!()).toBe(null)
        // The shell exits (the exit channel of the open call): no more asking.
        const exit = named('plugin:terminal|open')[0].args.exit as { onmessage(code: number): void }
        exit.onmessage(0)
        calls.length = 0
        expect(await handle.cwd!()).toBe(null)
        expect(named('plugin:terminal|cwd')).toEqual([])
    })
})
