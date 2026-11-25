// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect } from 'vitest'
import { memoryVfs } from '@joinezco/storage'
import { STAND_IN_BANNER, standInShell } from './shell'
import { waitFor } from '../test/utils'

/**
 * The demo's stand-in shell (shell.ts): what a terminal block opens in the
 * demo, where there is no machine. Driven as the editor drives a host:
 * keys in, bytes out.
 */
async function session(files: Record<string, string>, opts: { cwd?: string; hostCwd?: string } = {}) {
    const handle = await standInShell(memoryVfs(files)).open({ cols: 80, rows: 16, ...opts })
    let out = ''
    const decoder = new TextDecoder()
    handle.onOutput((bytes) => (out += decoder.decode(bytes)))
    let exit: number | null = null
    handle.onExit((code) => (exit = code))
    // What is on show, the colours taken out.
    // eslint-disable-next-line no-control-regex
    const text = () => out.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')
    /** Type a line and wait for the prompt after it. */
    const enter = async (line: string) => {
        const prompts = text().split('$ ').length
        handle.write(`${line}\r`)
        await waitFor(() => exit !== null || text().split('$ ').length > prompts, 3000)
    }
    return { handle, text, enter, exited: () => exit }
}

describe('The demo\'s stand-in shell', () => {
    it('says what it is, lists the vault, prints, and moves about', async () => {
        const s = await session({ 'plan.md': '# Plan', 'api/notes.md': '# API', '.terminal/x.log': 'record' })
        expect(s.text()).toContain(STAND_IN_BANNER)
        expect(s.text().endsWith('demo:/$ ')).toBe(true)
        await s.enter('ls')
        // Folders marked, hidden paths left out unless asked for.
        expect(s.text()).toContain('api/\r\nplan.md\r\n')
        expect(s.text()).not.toContain('.terminal')
        await s.enter('ls -a')
        expect(s.text()).toContain('.terminal/')
        await s.enter('echo checks passed')
        expect(s.text()).toContain('\r\nchecks passed\r\n')
        await s.enter('cd api')
        expect(await s.handle.cwd!()).toBe('/api')
        await s.enter('pwd')
        expect(s.text()).toContain('\r\n/api\r\ndemo:/api$ ')
        await s.enter('cd nowhere')
        expect(s.text()).toContain('cd: nowhere: no such folder')
        expect(await s.handle.cwd!()).toBe('/api')
        await s.enter('cd ..')
        expect(await s.handle.cwd!()).toBe('/')
        // What it is not, said when asked for.
        await s.enter('vim plan.md')
        expect(s.text()).toContain('vim: not in the demo\'s stand-in shell (try help)')
    })

    it('edits its line (Backspace, Ctrl+C), prints many rows, and exits', async () => {
        const s = await session({ 'plan.md': '# Plan' })
        s.handle.write('echo helx\x7flo')
        await s.enter('')
        expect(s.text()).toContain('\r\nhello\r\n')
        s.handle.write('echo never\x03')
        await waitFor(() => s.text().endsWith('^C\r\ndemo:/$ '), 2000)
        await s.enter('seq 1500')
        expect(s.text()).toContain('\r\n1\r\n2\r\n')
        expect(s.text()).toContain('\r\n1500\r\ndemo:/$ ')
        await s.enter('exit')
        expect(s.exited()).toBe(0)
        // Typed after the end: nothing.
        const before = s.text()
        s.handle.write('echo late\r')
        expect(s.text()).toBe(before)
    })

    it('starts in the note\'s folder, or where the last session was if that is still a folder', async () => {
        const files = { 'plan.md': '# Plan', 'api/notes.md': '# API', 'api/v2/spec.md': '# Spec' }
        expect(await (await session(files, { cwd: 'api' })).handle.cwd!()).toBe('/api')
        expect(await (await session(files, { cwd: 'api', hostCwd: '/api/v2' })).handle.cwd!()).toBe('/api/v2')
        // Gone since, or a file: the note's folder.
        expect(await (await session(files, { cwd: 'api', hostCwd: '/api/v3' })).handle.cwd!()).toBe('/api')
        expect(await (await session(files, { cwd: '/', hostCwd: '/plan.md' })).handle.cwd!()).toBe('/')
    })
})
