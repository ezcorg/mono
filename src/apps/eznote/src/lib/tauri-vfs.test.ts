// SPDX-License-Identifier: AGPL-3.0-only
import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * The adapter's handling of the editor's terminal records (`.terminal/`):
 * what it asks of Tauri's fs plugin and of the terminal plugin. The plugins
 * are stand-ins here (the real modes on disk are held by the Rust test of
 * `secure_history`, and seen by hand in the app); this holds the plumbing:
 * which calls carry a mode, that the folder is tightened once before the
 * first write, and that nothing is written through a link.
 */
const calls: { name: string; args: unknown[] }[] = []
const links = new Set<string>()
vi.mock('@tauri-apps/plugin-fs', () => {
    const record = (name: string) => (...args: unknown[]) => {
        calls.push({ name, args })
        return Promise.resolve()
    }
    return {
        readTextFile: record('readTextFile'),
        writeTextFile: record('writeTextFile'),
        readFile: record('readFile'),
        writeFile: record('writeFile'),
        rename: record('rename'),
        mkdir: record('mkdir'),
        exists: record('exists'),
        readDir: record('readDir'),
        remove: record('remove'),
        watch: record('watch'),
        stat: (path: string) => Promise.resolve({ isDirectory: false, isSymlink: false, size: 3, mtime: null, atime: null, birthtime: null, path }),
        lstat: (path: string) => (links.has(path) ? Promise.resolve({ isDirectory: false, isSymlink: true, size: 3, mtime: null, atime: null, birthtime: null }) : Promise.reject(new Error('no such file'))),
    }
})
vi.mock('@tauri-apps/api/core', () => ({
    invoke: (name: string, args: unknown) => {
        calls.push({ name, args: [args] })
        return Promise.resolve()
    },
}))

const { createTauriVfs } = await import('./tauri-vfs')
const named = (name: string) => calls.filter((call) => call.name === name)

describe('The host filesystem adapter and terminal records', () => {
    beforeEach(() => {
        calls.length = 0
        links.clear()
    })

    it('makes the records\' folder and its files the user\'s alone, and leaves a note\'s mode to the system', async () => {
        const fs = createTauriVfs('/home/theo/Documents/eznote')
        await fs.mkdir('.terminal', { recursive: true })
        expect(named('mkdir')[0].args).toEqual(['/home/theo/Documents/eznote/.terminal', { recursive: true, mode: 0o700 }])
        await fs.writeFile('.terminal/k3x9qa7b.log', 'record')
        await fs.writeFile('.terminal/.gitignore', '*\n')
        expect(named('writeTextFile').map((call) => call.args)).toEqual([
            ['/home/theo/Documents/eznote/.terminal/k3x9qa7b.log', 'record', { mode: 0o600 }],
            ['/home/theo/Documents/eznote/.terminal/.gitignore', '*\n', { mode: 0o600 }],
        ])
        // What was there before (an earlier build's folder) is tightened, once, before the first write.
        expect(named('plugin:terminal|secure').map((call) => call.args)).toEqual([[{ dir: '/home/theo/Documents/eznote/.terminal' }]])
        expect(calls.findIndex((call) => call.name === 'plugin:terminal|secure')).toBeLessThan(calls.findIndex((call) => call.name === 'writeTextFile'))
        // A note, and a folder of notes: as before.
        calls.length = 0
        await fs.mkdir('api', { recursive: true })
        await fs.writeFile('api/plan.md', '# Plan')
        await fs.writeFile('notes/.terminal-notes.md', 'not the folder')
        expect(named('mkdir')[0].args).toEqual(['/home/theo/Documents/eznote/api', { recursive: true }])
        expect(named('writeTextFile').map((call) => call.args.length)).toEqual([2, 2])
        expect(named('plugin:terminal|secure')).toEqual([])
    })

    it('writes no record through a link, and says a linked record is a link', async () => {
        const fs = createTauriVfs('/home/theo/Documents/eznote')
        links.add('/home/theo/Documents/eznote/.terminal/k3x9qa7b.log')
        await expect(fs.writeFile('.terminal/k3x9qa7b.log', 'record')).rejects.toThrow(/a link/)
        expect(named('writeTextFile')).toEqual([])
        // Read as what it is, not as what it points at: the editor takes only a file for a record.
        expect((await fs.stat('.terminal/k3x9qa7b.log'))?.type).toBe(64)
        expect((await fs.stat('.terminal/other001.log'))?.type).toBe(1)
        // The folder too, were it a link.
        links.add('/home/theo/Documents/eznote/.terminal')
        expect((await fs.stat('.terminal'))?.type).toBe(64)
    })
})
