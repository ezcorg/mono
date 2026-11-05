// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect } from 'vitest'
import { memoryVfs } from '@joinezco/storage'
import { Config, NotPermitted, fromZod, fieldsOf, defaultsOf, check, z } from './index.js'

const schema = fromZod(
    z.object({
        comments: z
            .object({
                openOnClick: z.boolean().default(false).describe('A click on commented text looks at its comment.'),
                step: z.number().min(0).max(64).default(32).describe('How far a card steps out, in pixels.'),
                layout: z.enum(['panel', 'column', 'float']).default('panel'),
            })
            .meta({ title: 'Comments' }),
        editor: z.object({ font: z.string().default('').describe('The face the note is set in.') }).meta({ title: 'The note' }),
    }),
    { title: 'Editor settings' },
)

const tick = (ms = 80) => new Promise((r) => setTimeout(r, ms))

/** Wait (polling) for `ready` to say yes. */
async function until(ready: () => Promise<boolean> | boolean, ms = 2000) {
    const end = Date.now() + ms
    while (!(await ready())) {
        if (Date.now() > end) throw new Error('not within time')
        await new Promise((resolve) => setTimeout(resolve, 10))
    }
}

describe('The schema', () => {
    it('lists the fields a UI shows, grouped, with their kinds and defaults', () => {
        const fields = fieldsOf(schema)
        expect(fields.map((f) => f.path)).toEqual(['comments.openOnClick', 'comments.step', 'comments.layout', 'editor.font'])
        expect(fields[0]).toMatchObject({ kind: 'boolean', label: 'Open on click', group: ['Comments'], default: false })
        expect(fields[1]).toMatchObject({ kind: 'number', minimum: 0, maximum: 64, default: 32 })
        expect(fields[2]).toMatchObject({ kind: 'enum', options: [{ value: 'panel', label: 'Panel' }, { value: 'column', label: 'Column' }, { value: 'float', label: 'Float' }] })
        expect(fields[3]).toMatchObject({ kind: 'string', group: ['The note'], description: 'The face the note is set in.' })
        expect(defaultsOf(schema)).toEqual({ comments: { openOnClick: false, step: 32, layout: 'panel' }, editor: { font: '' } })
        // Nothing is required of a file, at any level.
        expect(JSON.stringify(schema)).not.toContain('"required"')
    })

    it('keeps what a file gets right and reports the rest', () => {
        const { value, problems } = check(schema, { comments: { openOnClick: 'yes', step: 99, layout: 'float', extra: 1 }, editor: { font: 'Georgia' } })
        expect(value).toEqual({ comments: { layout: 'float', extra: 1 }, editor: { font: 'Georgia' } })
        expect(problems.map((p) => p.path)).toEqual(['comments.openOnClick', 'comments.step'])
        expect(problems[1].message).toBe('must be at most 64')
    })
})

describe('Settings in files', () => {
    it('reads the defaults, writes a scope to its file (YAML, with the schema beside), and lays scopes over one another', async () => {
        const fs = memoryVfs()
        const config = await Config.open({ fs, schema, user: 'theo', device: 'laptop', instance: 'notes' })
        expect(config.get()).toMatchObject({ comments: { openOnClick: false, step: 32 } })
        expect(config.scopes()).toEqual(['global', 'device', 'instance'])
        expect(config.file('global')).toBe('.settings/theo/global.yaml')
        expect(config.file('device')).toBe('.settings/theo/devices/laptop.yaml')
        expect(config.file('instance')).toBe('.settings/theo/instances/notes.yaml')
        // Opening writes nothing; the first file written brings the schema beside it.
        expect(await fs.exists('.settings')).toBe(false)

        await config.set('comments.step', 40)
        expect(config.get('comments.step')).toBe(40)
        // (The schema is written after the settings, not awaited by `set`.)
        await until(() => fs.exists('.settings/schema.json'))
        expect(JSON.parse(await fs.readFile('.settings/schema.json')).properties.comments.properties.step.maximum).toBe(64)
        const text = await fs.readFile('.settings/theo/global.yaml')
        expect(text).toContain('# yaml-language-server: $schema=../schema.json')
        expect(text).toContain('step: 40')
        // The device over the vault, the instance over the device.
        await config.set('comments.step', 48, 'device')
        expect(config.get('comments.step')).toBe(48)
        await config.set('comments.step', 56, 'instance')
        expect(config.get('comments.step')).toBe(56)
        expect(config.at('global')).toEqual({ comments: { step: 40 } })
        await config.unset('comments.step', 'instance')
        expect(config.get('comments.step')).toBe(48)
        // Two values set at once, to one file: the file ends with both.
        await Promise.all([config.set('comments.openOnClick', true, 'device'), config.set('comments.layout', 'float', 'device')])
        const device = await fs.readFile('.settings/theo/devices/laptop.yaml')
        expect(device).toContain('openOnClick: true')
        expect(device).toContain('layout: float')
        expect(device).toContain('step: 48')
        expect(await fs.readFile('.settings/theo/instances/notes.yaml')).not.toContain('step')
        // Another reader of the same files sees the same.
        const other = await Config.open({ fs, schema, user: 'theo', device: 'laptop' })
        expect(other.get('comments.step')).toBe(48)
        config.close()
        other.close()
    })

    it('keeps a file’s comments and order as a value is set, and writes JSON when asked', async () => {
        const fs = memoryVfs({
            '.settings/global.yaml': '# mine\ncomments:\n  layout: column # beside the text\n  step: 8\n',
        })
        const config = await Config.open({ fs, schema })
        expect(config.get('comments.layout')).toBe('column')
        await config.set('comments.openOnClick', true)
        const text = await fs.readFile('.settings/global.yaml')
        expect(text).toContain('# mine')
        expect(text).toContain('layout: column # beside the text')
        expect(text.indexOf('layout')).toBeLessThan(text.indexOf('openOnClick'))
        config.close()

        const jsonFs = memoryVfs()
        const json = await Config.open({ fs: jsonFs, schema, format: 'json', device: 'd1' })
        await json.set('editor.font', 'Georgia', 'device')
        expect(json.file('device')).toBe('.settings/devices/d1.json')
        expect(JSON.parse(await jsonFs.readFile('.settings/devices/d1.json'))).toEqual({ editor: { font: 'Georgia' } })
        json.close()
    })

    it('follows the files as they change, and leaves a wrong value out', async () => {
        const fs = memoryVfs()
        const config = await Config.open({ fs, schema, user: 'theo' })
        const seen: unknown[] = []
        config.subscribe((c) => seen.push(c.get('comments.step')))
        await fs.mkdir('.settings/theo', { recursive: true })
        await fs.writeFile('.settings/theo/global.yaml', 'comments:\n  step: 12\n')
        await tick()
        expect(config.get('comments.step')).toBe(12)
        expect(seen).toEqual([12])
        await fs.writeFile('.settings/theo/global.yaml', 'comments:\n  step: 999\n  layout: float\n')
        await tick()
        expect(config.get('comments.step')).toBe(32)
        expect(config.get('comments.layout')).toBe('float')
        expect(config.problems()).toEqual([{ scope: 'global', path: 'comments.step', message: 'must be at most 64' }])
        // A file that cannot be read is reported, not read: the values last
        // read from it stand meanwhile (`repair` writes them afresh).
        await fs.writeFile('.settings/theo/global.yaml', 'comments: [\n')
        await tick()
        expect(config.get('comments.layout')).toBe('float')
        expect(config.problems()[0].message).toContain('could not be read')
        config.close()
    })

    it('writes nothing that does not read back, and takes out a path whose parents are not there', async () => {
        const fs = memoryVfs({ '.settings/theo/global.yaml': '# kept\ncomments: { step: 40\n' })
        const config = await Config.open({ fs, schema, user: 'theo' })
        // A file that does not parse takes no choice; the file is kept.
        await expect(config.set('comments.step', 24)).rejects.toThrow()
        expect(await fs.readFile('.settings/theo/global.yaml')).toBe('# kept\ncomments: { step: 40\n')
        // Taking out what is not there writes the file unchanged, no throw.
        const other = memoryVfs({ '.settings/theo/global.yaml': 'comments:\n  step: 40\n' })
        const second = await Config.open({ fs: other, schema, user: 'theo' })
        await second.unset('files.autosave')
        expect(await other.readFile('.settings/theo/global.yaml')).toContain('step: 40')
    })

    it('keeps a file of comments alone, and writes block style into an emptied `{}`', async () => {
        const fs = memoryVfs({ '.settings/theo/global.yaml': '# just a note to myself\n' })
        const config = await Config.open({ fs, schema, user: 'theo' })
        await config.set('comments.step', 24)
        const text = await fs.readFile('.settings/theo/global.yaml')
        expect(text).toContain('# just a note to myself')
        expect(text).toMatch(/^comments:\n {2}step: 24$/m)
        const emptied = memoryVfs({ '.settings/theo/global.yaml': '# yaml-language-server: $schema=../schema.json\n\n{}\n' })
        const second = await Config.open({ fs: emptied, schema, user: 'theo' })
        await second.set('comments.step', 24)
        const after = await emptied.readFile('.settings/theo/global.yaml')
        expect(after).not.toContain('{')
        expect(after).toMatch(/^comments:\n {2}step: 24$/m)
    })

    it('keeps the values last read while a file does not parse, and repairs it: the text to a .bak, the file afresh', async () => {
        const fs = memoryVfs({ '.settings/theo/global.yaml': 'comments:\n  step: 24\n' })
        const config = await Config.open({ fs, schema, user: 'theo' })
        expect(config.get('comments.step')).toBe(24)
        await fs.writeFile('.settings/theo/global.yaml', 'comments:\n  step: 24\nk1:typed [\n')
        await config.reload()
        expect(config.get('comments.step')).toBe(24)
        const bak = await config.repair('global')
        expect(bak).toBe('.settings/theo/global.yaml.bak')
        expect(await fs.readFile(bak!)).toContain('k1:typed [')
        const fresh = await fs.readFile('.settings/theo/global.yaml')
        expect(fresh).toMatch(/^comments:\n {2}step: 24$/m)
        await config.set('comments.step', 30)
        expect(config.get('comments.step')).toBe(30)
        expect(await config.repair('global')).toBeNull()
    })

    it('repairs a broken file keeping its comments and every key that parses, the original in a .bak', async () => {
        const fs = memoryVfs({ '.settings/theo/global.yaml': '# mine: keep me\ncomments:\n  step: 24\n  layout: float\nfoo: [\n' })
        const config = await Config.open({ fs, schema, user: 'theo' })
        expect(await config.repair('global')).toBe('.settings/theo/global.yaml.bak')
        const text = await fs.readFile('.settings/theo/global.yaml')
        expect(text).toContain('# mine: keep me')
        expect(text).toMatch(/step: 24/)
        expect(text).toMatch(/layout: float/)
        expect(text).not.toContain('foo: [')
        expect(await fs.readFile('.settings/theo/global.yaml.bak')).toContain('foo: [')
        expect(config.get('comments.step')).toBe(24)
        expect(config.get('comments.layout')).toBe('float')
    })

    it('opens a file that does not parse with the values last read well (kept beside it), and repair puts them back', async () => {
        const fs = memoryVfs({ '.settings/theo/global.yaml': '# mine\ncomments:\n  step: 24\n' })
        const first = await Config.open({ fs, schema, user: 'theo' })
        expect(first.get('comments.step')).toBe(24)
        await until(() => fs.exists('.settings/theo/.global.yaml.good.json'))
        first.close()
        // Broken where the value was: a fresh open still says 24, not 32.
        await fs.writeFile('.settings/theo/global.yaml', '# mine\ncomments:\n  step: [24\n')
        const second = await Config.open({ fs, schema, user: 'theo' })
        expect(second.get('comments.step')).toBe(24)
        expect(second.problems()[0].message).toContain('could not be read')
        await second.repair('global')
        const text = await fs.readFile('.settings/theo/global.yaml')
        expect(text).toContain('# mine')
        expect(text).toMatch(/step: 24/)
        expect(second.get('comments.step')).toBe(24)
        expect(second.problems()).toEqual([])
    })

    it('refuses a user, device, instance or folder that is not one plain name', async () => {
        const fs = memoryVfs()
        for (const bad of ['', '..', '.', 'a/b', 'a\\b', '../theo', 'x\u0000y']) {
            await expect(Config.open({ fs, schema, user: bad })).rejects.toThrow('Not a name for user')
            await expect(Config.open({ fs, schema, user: 'theo', device: bad })).rejects.toThrow('Not a name for device')
            await expect(Config.open({ fs, schema, user: 'theo', instance: bad })).rejects.toThrow('Not a name for instance')
            await expect(Config.open({ fs, schema, user: 'theo', of: bad })).rejects.toThrow('Not a name for of')
        }
        for (const bad of ['', '/', '..', 'a/../b', 'a//b']) await expect(Config.open({ fs, schema, root: bad })).rejects.toThrow('Not a folder')
        // A nested folder, and a leading or trailing slash, are fine.
        const nested = await Config.open({ fs, schema, root: '/.config/editor/' })
        expect(nested.root).toBe('.config/editor')
        expect(nested.file('global')).toBe('.config/editor/global.yaml')
        nested.close()
    })

    it('lets a user change another’s settings only where that user says so', async () => {
        const fs = memoryVfs()
        const alice = await Config.open({ fs, schema, user: 'alice' })
        await alice.set('comments.step', 20)
        const theo = await Config.open({ fs, schema, user: 'theo', of: 'alice' })
        expect(theo.get('comments.step')).toBe(20)
        expect(theo.file('global')).toBe('.settings/alice/global.yaml')
        await expect(theo.set('comments.step', 24)).rejects.toBeInstanceOf(NotPermitted)
        expect(await fs.readFile('.settings/alice/global.yaml')).toContain('step: 20')
        await alice.set('access.editors', ['theo'])
        await tick()
        await theo.set('comments.step', 24)
        await tick()
        expect(alice.get('comments.step')).toBe(24)
        // The grant taken away, the next write is refused again.
        await alice.set('access.editors', [])
        await tick()
        await expect(theo.set('comments.step', 28)).rejects.toBeInstanceOf(NotPermitted)
        // The reserved setting is the file's, never a UI field.
        expect(alice.fields().some((f) => f.path.startsWith('access'))).toBe(false)
        alice.close()
        theo.close()
    })
})
