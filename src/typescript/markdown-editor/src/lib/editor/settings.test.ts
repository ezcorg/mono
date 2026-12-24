// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect } from 'vitest'
import { userEvent } from '@vitest/browser/context'
import { memoryVfs } from '@joinezco/storage'
import { Vault } from '@joinezco/vault'
import { getJSONSchema } from '@joinezco/codemirror-json-schema'
import { createEditor, settingsOf, MarkdownEditor } from './index'
import { confirmSettingsInput, settingsEntries } from './settings'
import { paletteCommands, setAutosave } from './commands/palette'
import { parseDocument } from 'yaml'
import { createTestContainer, frames, mod, trackEditors, waitFor } from '../../test/utils'
import { testingOf } from './testing'

/**
 * The reader's settings: files in the vault over the editor's own
 * choices, read as they change; the toolbar's settings mode made from the
 * schema; the file opened as code with the schema's help.
 */

const { created, openVault } = trackEditors()

const NOTE = '# Note\n\nSome text to comment on, and more of it after.\n'
const COMMENT = ['comments/Note/alice 2026-09-13 12.01.md', '![[Note#:~:text=text%20to%20comment]]\n\nA comment.\n'] as const

async function open(files: Record<string, string>, extra: Parameters<typeof openVault>[1] = {}) {
    const made = await openVault(files, {
        path: 'Note.md',
        identity: 'theo',
        autoSave: true,
        watch: true,
        size: { width: 1100 },
        services: ['resolver', 'index', 'search', 'files', 'comments'],
        settings: { instance: 'test' },
        until: (editor) => editor.getText().includes('Some text'),
        ...extra,
    })
    const settings = made.settings!
    await settings.ready
    return { ...made, settings }
}

const root = (editor: MarkdownEditor) => editor.view.dom.closest('.ezco-mde') as HTMLElement
const input = (c: HTMLElement) => c.querySelector('.cm-toolbar-input') as HTMLInputElement
const results = (c: HTMLElement) => [...c.querySelectorAll<HTMLElement>('.cm-search-result')]
const labels = (c: HTMLElement) => results(c).map((r) => r.querySelector('.cm-search-result-label')?.textContent ?? '')
/** A palette command run by its name, as a person does: the field, `>`, the
 *  name, its row first, Enter. (The save dot's menu that had "Save as you
 *  type" and "Repair the settings file" is gone: they are the palette's.) */
async function runCommand(c: HTMLElement, typed: string, title: string) {
    await userEvent.click(input(c))
    await userEvent.keyboard(`{Control>}a{/Control}>${typed}`)
    await waitFor(() => labels(c)[0] === title, 2000)
    await userEvent.keyboard('{Enter}')
}
const entry = (c: HTMLElement, text: string) => results(c).find((r) => r.textContent?.includes(text))

/**
 * A disk whose writes the test holds (Firefox's OPFS on a slow disk, where a
 * write takes up to seconds, is the case it stands for). Writes pass
 * straight through until `hold(true)`; then each waits on the disk until
 * `release()` lets it land, so a test puts a write *under* the typing where
 * it chooses: at a given key, while the view's own write is on the disk,
 * once it has landed. No clock: the test decides when a write lands.
 * `held()` counts the writes waiting, `inFlight()` those not yet landed.
 */
interface HeldDisk {
    hold(on: boolean): void
    held(): number
    release(): void
    inFlight(): number
}
function heldDisk<T extends { writeFile(path: string, data: string): Promise<void> }>(base: T): T & HeldDisk {
    const disk = Object.create(base) as T & HeldDisk
    let holding = false
    let writing = 0
    const waiting: (() => void)[] = []
    disk.writeFile = async (path: string, data: string | Uint8Array) => {
        writing++
        try {
            if (holding) await new Promise<void>((land) => waiting.push(land))
            return await base.writeFile(path, data as string)
        } finally {
            writing--
        }
    }
    disk.hold = (on) => {
        holding = on
        if (!on) disk.release()
    }
    disk.held = () => waiting.length
    disk.release = () => {
        for (const land of waiting.splice(0)) land()
    }
    disk.inFlight = () => writing
    return disk
}

/** A condition as a promise (for `drain`: let writes land until it holds). */
const waitForPromise = (cond: () => boolean) => waitFor(cond, 8000, 5)

/** `work` done, the disk's held writes let land as they arrive (each when
 *  it is on the disk: a condition, not a time) until it is. */
async function drain<R>(disk: HeldDisk, work: Promise<R>): Promise<R> {
    let done = false
    const finished = work.finally(() => (done = true))
    while (!done) {
        await waitFor(() => done || disk.held() > 0, 8000, 5)
        disk.release()
    }
    return finished
}

/** Until nothing is in flight: no write on the disk, the editor idle (no
 *  save scheduled or under way), twice with a frame between (a write
 *  landing may schedule the next). */
async function quietOn(editor: MarkdownEditor, disk: HeldDisk): Promise<void> {
    for (let round = 0; round < 2; round++) {
        disk.release()
        await waitFor(() => disk.inFlight() === 0, 8000, 10)
        await testingOf(editor)!.whenIdle()
        await frames(2)
    }
}

describe('Settings', () => {
    it('reads the schema’s defaults, a file in the vault over them (the face, the measure, a comment’s click), and the file again as it changes', async () => {
        const { editor, vault, settings } = await open({
            'Note.md': NOTE,
            [COMMENT[0]]: COMMENT[1],
            '.settings/theo/global.yaml': 'editor:\n  font: Georgia, serif\n  measure: 30\ncomments:\n  openOnClick: true\n',
        })
        expect(settings.get('editor.font')).toBe('Georgia, serif')
        expect(settings.get('comments.openOnClick')).toBe(true)
        expect(settings.chosen('comments.step')).toBeUndefined()
        expect(settings.get('comments.step')).toBe(32)
        expect(settings.get('comments.anchored')).toBe(true)
        expect(settings.scopes()).toEqual(['global', 'device', 'instance'])
        expect(settings.file('instance')).toBe('.settings/theo/instances/test.yaml')
        // The schema beside the files, for other editors.
        // (The schema goes beside the files once one is written.)
        await settings.set('comments.step', 24, 'instance')
        await waitFor(async () => vault.fs.exists('.settings/schema.json'), 3000)
        expect(JSON.parse(await vault.fs.readFile('.settings/schema.json')).title).toBe('Editor settings')
        expect(settings.get('comments.step')).toBe(24)
        // The note set in the chosen face, at the chosen measure.
        // (The editor's own face lists Georgia as a fallback: the chosen one leads.)
        await waitFor(() => getComputedStyle(editor.view.dom).fontFamily.startsWith('Georgia'), 2000)
        const host = editor.view.dom.parentElement as HTMLElement
        // (The measure is in `--ezco-mde-text-base`, which may be in rems.)
        const base = () => {
            const v = getComputedStyle(host).getPropertyValue('--ezco-mde-text-base').trim()
            return v.endsWith('rem') ? parseFloat(v) * parseFloat(getComputedStyle(document.documentElement).fontSize) : parseFloat(v)
        }
        expect(getComputedStyle(host).maxWidth).toBe(`${base() * 30}px`)
        // A click on the commented text looks at the comment, as the file asks.
        const comments = (editor.storage as any).comments
        await waitFor(() => comments.comments().length === 1 && comments.comments()[0].target.range, 3000)
        const r = comments.comments()[0].target.range
        const at = editor.view.coordsAtPos(r.from + 2)
        const box = editor.view.dom.getBoundingClientRect()
        await userEvent.click(editor.view.dom, { position: { x: at.left - box.left, y: at.top - box.top + 4 } })
        await waitFor(() => comments.active() === comments.comments()[0].id, 2000)
        // The file changed by hand (or by a sync): the editor follows.
        await vault.fs.writeFile('.settings/theo/global.yaml', 'editor:\n  measure: 40\n')
        await waitFor(() => settings.get('editor.measure') === 40, 3000)
        expect(settings.get('editor.font')).toBe('')
        await waitFor(() => getComputedStyle(editor.view.dom).fontFamily.startsWith('"Source Serif 4"'), 2000)
        expect(getComputedStyle(host).maxWidth).toBe(`${base() * 40}px`)
        // A value the file gets wrong is left out, and the editor's own stands.
        await vault.fs.writeFile('.settings/theo/global.yaml', 'editor:\n  measure: 400\n')
        await waitFor(() => settings.config!.problems().length === 1, 3000)
        expect(settings.get('editor.measure')).toBe(38)
    })

    it('offers the settings in the toolbar: switches, choices and values, in a chosen scope, and the file to open as code with its schema', async () => {
        const { editor, container, vault, settings } = await open({ 'Note.md': NOTE })
        await userEvent.click(input(container))
        await userEvent.clear(input(container))
        // (`setting` is enough: the toolbar enters its settings mode on it.)
        await userEvent.type(input(container), 'setting')
        await waitFor(() => labels(container).some((l) => l.startsWith('Change settings for')), 3000)
        expect(input(container).value).toBe('settings/')
        // The scope first (the device, where a choice from the chrome goes),
        // then the file (second since m5), then every setting, grouped.
        expect(labels(container)[0]).toBe('Change settings for: this device')
        expect(labels(container)[1]).toBe(`Open the settings file (${settings.file('device')})`)
        expect(labels(container)).toContain('Comments › Open on click: off')
        expect(labels(container)).toContain('The note › Measure: 38')
        expect(labels(container)).toContain('Properties › Collapsed: on')
        // A switch flipped: the device's file has it, and the entry says so.
        entry(container, 'Open on click: off')!.click()
        await waitFor(() => settings.get('comments.openOnClick') === true, 2000)
        await waitFor(() => labels(container).includes('Comments › Open on click: on'), 2000)
        const deviceFile = settings.file('device')!
        await waitFor(async () => (await vault.fs.exists(deviceFile)) && (await vault.fs.readFile(deviceFile)).includes('openOnClick: true'), 3000)
        expect(await vault.fs.exists('.settings/theo/global.yaml')).toBe(false)
        // The scope cycled (the device, this editor, everywhere, round
        // again): a value typed then goes to the global file.
        entry(container, 'Change settings for')!.click()
        await waitFor(() => labels(container)[0] === 'Change settings for: this editor', 2000)
        entry(container, 'Change settings for')!.click()
        await waitFor(() => labels(container)[0] === 'Change settings for: everywhere', 2000)
        entry(container, 'Measure: 38')!.click()
        await waitFor(() => input(container).value === '38', 2000)
        await userEvent.clear(input(container))
        await userEvent.type(input(container), '30{Enter}')
        await waitFor(() => settings.get('editor.measure') === 30, 2000)
        await waitFor(() => labels(container).includes('The note › Measure: 30'), 2000)
        await waitFor(async () => (await vault.fs.exists('.settings/theo/global.yaml')) && (await vault.fs.readFile('.settings/theo/global.yaml')).includes('measure: 30'), 3000)
        expect(settings.chosen('editor.measure')).toBe(30)
        // Out of range: refused, the setting as it was.
        entry(container, 'Measure: 30')!.click()
        await waitFor(() => input(container).value === '30', 2000)
        await userEvent.clear(input(container))
        await userEvent.type(input(container), '500{Enter}')
        // (Was a 200 ms sleep.) The entry answered: refused, the list drawn
        // again with the value as it was.
        await waitFor(() => labels(container).some((l) => l.includes('Measure: 30')), 2000)
        expect(settings.get('editor.measure')).toBe(30)
        // Narrowed by what is typed after `settings/`.
        await userEvent.clear(input(container))
        await userEvent.type(input(container), 'settings/anch')
        await waitFor(() => labels(container).filter((l) => !l.startsWith('Change') && !l.startsWith('Open')).join() === 'Comments › Anchored: on', 2000)
        // The file, opened as code: the YAML in a code view with the
        // schema (completion and checking) and the note's chrome put away.
        await userEvent.clear(input(container))
        await userEvent.type(input(container), 'setting')
        await waitFor(() => !!entry(container, 'Open the settings file'), 3000)
        entry(container, 'Open the settings file')!.click()
        const persistence = (editor.storage as any).persistence
        await waitFor(() => persistence.options.filepath === '.settings/theo/global.yaml' && !!persistence.codeView, 4000)
        expect(root(editor).classList.contains('ezco-mde--code-file')).toBe(true)
        const code = persistence.codeView as { state: unknown; dom: HTMLElement; dispatch: (tr: unknown) => void }
        // The code view draws its text a moment after it is made (later under load).
        await waitFor(() => !!code.dom.textContent?.includes('measure: 30'), 3000)
        await waitFor(() => (getJSONSchema(code.state as never) as { title?: string } | void)?.title === 'Editor settings', 4000)
        expect(input(container).value).toBe('.settings/theo/global.yaml')
        // A wrong value typed is marked by the schema's check.
        const text = (code as unknown as { state: { doc: { toString(): string } } }).state.doc.toString()
        code.dispatch({ changes: { from: text.length, insert: '\ncomments:\n  step: "wide"\n' } })
        await waitFor(() => !!code.dom.querySelector('.cm-lintRange, .cm-lintRange-error, .cm-lintPoint'), 6000)
    })

    it('opens the settings file as code with its schema’s completion, checking and colours, and saves it beside a version log', async () => {
        // A vault with a version log, as the `?peer` demo and eznote give
        // one: the log keeps no hidden path, so the settings file is read
        // and written as a plain file of the filesystem.
        const { editor, vault, settings, persistence, events } = await open({ 'Note.md': NOTE }, { services: ['resolver', 'index', 'search', 'files', 'comments', 'versions'] })
        expect(persistence.options.versions).toBeTruthy()
        const path = (await settings.config!.ensure('global'))!
        await persistence.loadFile(path)
        await waitFor(() => !!persistence.codeView, 4000)
        const code = persistence.codeView!
        // (The schema's field is there once the file's extensions arrive.)
        const schemaTitle = () => {
            try {
                return (getJSONSchema(code.state as never) as { title?: string } | void)?.title
            } catch {
                return undefined
            }
        }
        await waitFor(() => schemaTitle() === 'Editor settings', 4000)
        // Typed as a person types: the whole file replaced, then a key's
        // first letters on a line of their own.
        code.focus()
        await userEvent.keyboard(mod('a'))
        await userEvent.keyboard('{Backspace}')
        await userEvent.keyboard('editor:{Enter}')
        // (A line's indent is typed: nothing indents after `editor:`.)
        await userEvent.keyboard('  measure: 30{Enter}')
        await userEvent.keyboard('{Shift>}{Home}{/Shift}{Backspace}')
        await userEvent.keyboard('fr')
        // Completion opens with the schema's keys.
        await waitFor(() => !!document.querySelector('.cm-tooltip-autocomplete'), 3000)
        const options = [...document.querySelectorAll('.cm-tooltip-autocomplete li')].map((li) => li.textContent ?? '')
        expect(options.some((o) => o.startsWith('frontMatter'))).toBe(true)
        // Taken by a click on its row, as a person picks it with the
        // pointer: CodeMirror ignores Enter in the first moments after the
        // list opens (`interactionDelay`, which keeps no state a test can
        // read), a click on an option it applies at once. (Was a 150 ms
        // sleep, then Enter.)
        const row = [...document.querySelectorAll<HTMLElement>('.cm-tooltip-autocomplete li')].find((li) => (li.textContent ?? '').startsWith('frontMatter'))!
        await userEvent.click(row)
        await waitFor(() => /^frontMatter/m.test(code.state.doc.toString()), 2000)
        // A wrong value is marked by the schema's check.
        await userEvent.keyboard('{Control>}{End}{/Control}{Enter}')
        await userEvent.keyboard('  summary: bogus')
        await waitFor(() => !!code.dom.querySelector('.cm-lintRange'), 6000)
        // Coloured: a key in its own colour, not the text's ink.
        const key = [...code.dom.querySelectorAll('.cm-line span')].find((span) => span.textContent === 'editor') as HTMLElement
        expect(key).toBeTruthy()
        expect(getComputedStyle(key).color).not.toBe(getComputedStyle(key.closest('.cm-line')!).color)
        // Saved, through the filesystem: no error, the setting read back.
        await waitFor(async () => (await vault.fs.readFile(path)).includes('measure: 30'), 4000)
        await waitFor(() => settings.get('editor.measure') === 30, 3000)
        expect(events.filter((e) => e.type === 'error')).toEqual([])
        expect(editor.isDestroyed).toBe(false)
    })

    it('holds “Save as you type” off while its own file is typed in, says unsaved, and saves on ⌘S (the maintainer’s report)', async () => {
        const { editor, container, vault, settings, persistence } = await open({ 'Note.md': NOTE })
        const path = (await settings.config!.ensure('device'))!
        await persistence.loadFile(path)
        await waitFor(() => !!persistence.codeView, 4000)
        const code = persistence.codeView!
        const disk = () => vault.fs.readFile(path) as Promise<string>
        // The save's state as the test surface reads it (the dot is gone).
        const save = () => testingOf(editor)!.state().save
        expect(settings.get('files.autosave')).toBe(true)
        // Turned off from the palette's Commands, with the file open: a click
        // on the field (the editor's keys stay in the note), `>`, the name.
        await userEvent.click(input(container))
        await userEvent.keyboard('{Control>}a{/Control}>stop saving')
        await waitFor(() => labels(container)[0] === 'Stop saving as you type', 2000)
        await userEvent.keyboard('{Enter}')
        await waitFor(() => settings.get('files.autosave') === false, 2000)
        await waitFor(async () => /autosave: false/.test(await disk()), 2000)
        // The view shows what was written.
        await waitFor(() => /autosave: false/.test(code.state.doc.toString()), 2000)
        // Typed in the file: nothing written, it is unsaved, the
        // switch stays off. (It used to write the view's text, which had
        // no `autosave: false`, and the setting came back on.)
        code.focus()
        await userEvent.keyboard('{Control>}{End}{/Control}{Enter}# typed')
        await waitFor(() => save()?.state === 'dirty', 2000)
        expect(save()?.autosave).toBe(false)
        // (Was a 900 ms sleep, past the view's 500 ms autosave pause.) Idle:
        // no save scheduled or under way, so none is coming.
        await testingOf(editor)!.whenIdle()
        expect(await disk()).not.toContain('# typed')
        expect(settings.get('files.autosave')).toBe(false)
        // ⌘S writes the file, with the choice in it; saved.
        await userEvent.keyboard('{Control>}s{/Control}')
        await waitFor(async () => (await disk()).includes('# typed'), 3000)
        expect(await disk()).toMatch(/autosave: false/)
        await waitFor(() => save()?.state === 'saved', 2000)
        expect(settings.get('files.autosave')).toBe(false)
        // A choice made elsewhere while edits wait: the file gets the
        // choice alone, the view both, still unsaved; ⌘S writes both.
        code.focus()
        await userEvent.keyboard('{Enter}# waiting')
        await waitFor(() => save()?.state === 'dirty', 2000)
        await settings.set('comments.step', 24, 'device')
        await waitFor(async () => /step: 24/.test(await disk()), 3000)
        expect(await disk()).not.toContain('# waiting')
        await waitFor(() => /step: 24/.test(code.state.doc.toString()), 3000)
        expect(code.state.doc.toString()).toContain('# waiting')
        expect(code.state.doc.toString()).toMatch(/autosave: false/)
        expect(save()?.state).toBe('dirty')
        code.focus()
        await userEvent.keyboard('{Control>}s{/Control}')
        await waitFor(async () => (await disk()).includes('# waiting'), 3000)
        expect(await disk()).toMatch(/step: 24/)
        expect(await disk()).toMatch(/autosave: false/)
        await waitFor(() => settings.get('comments.step') === 24 && settings.get('files.autosave') === false, 2000)
        // Typed again, then the palette's switch turns it on: the edits are
        // written with the choice, and the view shows both.
        code.focus()
        await userEvent.keyboard('{Enter}# more')
        await waitFor(() => save()?.state === 'dirty', 2000)
        await runCommand(container, 'save as you', 'Save as you type')
        await waitFor(() => settings.get('files.autosave') === true, 2000)
        await waitFor(async () => /autosave: true/.test(await disk()) && (await disk()).includes('# more'), 3000)
        await waitFor(() => /autosave: true/.test(code.state.doc.toString()) && code.state.doc.toString().includes('# more'), 2000)
        // On: an edit is written after a pause, and the setting holds.
        code.focus()
        await userEvent.keyboard('{Control>}{End}{/Control}{Enter}# last')
        await waitFor(async () => (await disk()).includes('# last'), 3000)
        expect(settings.get('files.autosave')).toBe(true)
        await settings.unset('files.autosave', 'device')
        await settings.unset('comments.step', 'device')
    })

    it('keeps every typed line and the choice when the settings file is typed in and autosave turned off a moment later, on a slow disk, eight times', async () => {
        // A filesystem whose writes take a while (Firefox's OPFS on a disk:
        // up to seconds), so the view's own save and the choice's write
        // overlap, as they did for the maintainer.
        const base = memoryVfs({ 'Note.md': NOTE })
        const slow = heldDisk(base)
        const container = createTestContainer('settings-race')
        const editor = createEditor({ element: container, fs: { fs: slow, filepath: 'Note.md', autoSave: true }, settings: { instance: 'race' } })
        created.push({ editor, container } as never)
        const settings = settingsOf(editor)!
        await settings.ready
        const persistence = (editor.storage as any).persistence
        const path = (await settings.config!.ensure('device'))!
        await persistence.loadFile(path)
        await waitFor(() => !!persistence.codeView, 4000)
        const code = persistence.codeView!
        const disk = () => base.readFile(path) as Promise<string>
        const typed: string[] = []
        for (let round = 0; round < 8; round++) {
            if (!settings.get('files.autosave')) await settings.set('files.autosave', true)
            await waitFor(() => /autosave: true/.test(code.state.doc.toString()) || !/autosave/.test(code.state.doc.toString()), 4000)
            code.focus()
            const line = `# race ${round} ${Math.random().toString(36).slice(2, 7)}`
            typed.push(line)
            // The disk slow from here: the view's write waits on it.
            slow.hold(true)
            await userEvent.keyboard(`{Control>}{End}{/Control}{Enter}${line}`)
            // "A moment later" (it was 300-650 ms of the clock): in turn at
            // once (the view's save pause running), while the view's write
            // is on the disk, and once it has landed.
            const phase = (['at once', 'writing', 'written'] as const)[round % 3]
            if (phase === 'writing') await waitFor(() => slow.held() > 0, 4000, 5)
            if (phase === 'written') {
                await waitFor(() => slow.held() > 0, 4000, 5)
                await drain(slow, waitForPromise(() => !persistence.codeDirty && slow.inFlight() === 0))
            }
            // "Stop saving as you type", as the dot's switch and the Commands do.
            await drain(slow, settings.set('files.autosave', false))
            slow.hold(false)
            expect(settings.get('files.autosave')).toBe(false)
            const lines = code.state.doc.toString().split('\n')
            expect(typed.filter((l) => !lines.includes(l))).toEqual([])
            expect(code.state.doc.toString()).toMatch(/autosave: false/)
            expect(await disk()).toMatch(/autosave: false/)
        }
        // Once nothing is in flight still off (nothing in flight brings it
        // back; was a 1.5 s sleep), and ⌘S writes every line with the choice.
        await quietOn(editor, slow)
        expect(settings.get('files.autosave')).toBe(false)
        code.focus()
        await userEvent.keyboard('{Control>}s{/Control}')
        await waitFor(async () => { const d = await disk(); return typed.every((l) => d.includes(l)) }, 5000)
        expect(await disk()).toMatch(/autosave: false/)
        await settings.unset('files.autosave', 'device')
    }, 60_000)

    /** An editor on a filesystem whose writes the test holds (`heldDisk`:
     *  Firefox's OPFS on a disk), the device settings file open as code. */
    async function slowSettingsFile() {
        const base = memoryVfs({ 'Note.md': NOTE })
        const slow = heldDisk(base)
        const container = createTestContainer(`settings-slow-${Math.random().toString(36).slice(2, 6)}`)
        const editor = createEditor({ element: container, fs: { fs: slow, filepath: 'Note.md', autoSave: true }, settings: { instance: 'slow' } })
        created.push({ editor, container } as never)
        const settings = settingsOf(editor)!
        await settings.ready
        const persistence = (editor.storage as any).persistence
        const path = (await settings.config!.ensure('device'))!
        await persistence.loadFile(path)
        await waitFor(() => !!persistence.codeView, 4000)
        return { editor, settings, persistence, code: persistence.codeView!, path, disk: () => base.readFile(path) as Promise<string>, slow, quiet: () => quietOn(editor, slow) }
    }

    it('saves unsaved lines beside a change made to the file meanwhile, of which no notice came', async () => {
        const { settings, persistence, code, disk, path, slow, quiet } = await slowSettingsFile()
        await settings.set('files.autosave', false)
        await quiet()
        code.focus()
        await userEvent.keyboard('{Control>}{End}{/Control}{Enter}# mine')
        // Another tab's write: straight to the disk under this one.
        await slow.writeFile(path, `# theirs\n${await disk()}`)
        await persistence.save()
        expect(await disk()).toContain('# theirs')
        expect(await disk()).toContain('# mine')
        expect(code.state.doc.toString()).toContain('# theirs')
    })

    it('takes up what was typed while autosave was off once it is on', async () => {
        const { settings, code, disk, quiet } = await slowSettingsFile()
        await settings.set('files.autosave', false)
        await quiet()
        code.focus()
        await userEvent.keyboard('{Control>}{End}{/Control}{Enter}# late')
        await frames(5)
        expect(await disk()).not.toContain('# late')
        // (Set at a scope of its own file, so nothing else writes this one.)
        await settings.unset('files.autosave', 'device')
        await settings.set('files.autosave', true, 'global')
        await waitFor(() => code.state.doc.toString().includes('# late'), 1000)
        for (let i = 0; i < 80 && !(await disk()).includes('# late'); i++) await new Promise((r) => setTimeout(r, 50))
        expect(await disk()).toContain('# late')
    })

    it('empties a value held in another scope, and finds the file by the row’s own words', async () => {
        const { settings } = await open({ 'Note.md': NOTE })
        const standing = settings.get('keys.palette')
        await settings.set('keys.palette', 'Mod-j', 'global')
        expect(settings.get('keys.palette')).toBe('Mod-j')
        await confirmSettingsInput(settings, 'device', 'keys.palette', '')
        expect(settings.get('keys.palette')).toBe(standing)
        for (const q of ['open the', 'open settings']) expect(settingsEntries(settings, 'device', q).some((e) => e.id.startsWith('Open the settings file')), q).toBe(true)
    })

    it('never cuts the line being typed when a setting lands under it (F1: on, type at once, off)', async () => {
        const { editor, settings, code, disk, quiet, slow } = await slowSettingsFile()
        await settings.set('files.autosave', false)
        code.focus()
        await userEvent.keyboard('{Control>}{End}{/Control}{Enter}# start')
        // On from the dot's switch, then at once a new line typed key by key
        // while "Stop saving as you type" is written under it.
        await setAutosave(editor, true)
        code.focus()
        await userEvent.keyboard('{Control>}{End}{/Control}{Enter}')
        // "Off" written while the line is typed: its write held on the disk
        // and let land at the line's seventh key, under the typing.
        slow.hold(true)
        const off = settings.set('files.autosave', false)
        const line = '# round 1 d6xp'
        for (let i = 0; i < line.length; i++) {
            if (i === 7) await waitFor(() => slow.held() > 0, 4000, 5)
            if (i >= 7) slow.release()
            await userEvent.keyboard(line[i])
        }
        await drain(slow, off)
        slow.hold(false)
        // (Was a 1.2 s sleep: every write on the slow disk landed.)
        await quiet()
        const lines = code.state.doc.toString().split('\n')
        expect(lines).toContain('# round 1 d6xp')
        expect(lines).toContain('# start')
        expect(settings.get('files.autosave')).toBe(false)
        expect(settings.problem).toBeNull()
        // ⌘S: the file parses, with the line whole and the choice.
        code.focus()
        await userEvent.keyboard('{Control>}s{/Control}')
        await waitFor(async () => (await disk()).includes('# round 1 d6xp'), 4000)
        expect(parseDocument(await disk()).errors).toEqual([])
        expect(await disk()).toMatch(/autosave: false/)
        await settings.unset('files.autosave', 'device')
    }, 30_000)

    it('keeps every typed character whatever settings land under the typing: 50 rounds of random lines and slow writes (G1)', async () => {
        const { settings, code, disk, quiet, slow } = await slowSettingsFile()
        // A seeded generator, so a failure can be run again.
        let seed = 1234567
        const random = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648)
        const pick = (s: string) => s[Math.floor(random() * s.length)]
        const typed: string[] = []
        for (let round = 0; round < 50; round++) {
            // Comment lines (so the file stays YAML whatever the view's
            // indent after Enter), with spaces and `key: value` colons where
            // a word ends (the flush that once lost a space).
            const words = Array.from({ length: 2 + Math.floor(random() * 4) }, () => Array.from({ length: 1 + Math.floor(random() * 5) }, () => pick('abcdefghijklmnopqrstuvwxyz0123456789')).join(''))
            const line = random() < 0.5 ? `# r${round} ${words.join(' ')}` : `# k${round}x: ${words.join(' ')}`
            typed.push(line)
            code.focus()
            await userEvent.keyboard('{Control>}{End}{/Control}{Enter}')
            // A settings write started at a random key of the line, and let
            // land (held on the disk until then) at a later random key.
            const at = Math.floor(random() * line.length)
            const lands = at + Math.floor(random() * (line.length - at))
            let write: Promise<void> = Promise.resolve()
            slow.hold(true)
            for (let i = 0; i < line.length; i++) {
                if (i === at) write = random() < 0.7 ? settings.set('files.autosave', !settings.get('files.autosave')) : settings.set('comments.step', 16 + Math.floor(random() * 40))
                if (i >= lands) slow.release()
                await userEvent.keyboard(line[i])
            }
            await drain(slow, write)
            slow.hold(false)
            const lines = code.state.doc.toString().split('\n').map((l: string) => l.trim())
            const lost = typed.filter((l) => !lines.includes(l))
            if (lost.length) throw new Error(`round ${round}: ${JSON.stringify(lost)} not whole in ${JSON.stringify(code.state.doc.toString().split('\n').slice(-6))}`)
        }
        // Any change waiting on the typing done (was a 1.5 s pause), then
        // ⌘S: the file parses, every line in it.
        await quiet()
        code.focus()
        await userEvent.keyboard('{Control>}s{/Control}')
        await waitFor(async () => { const d = await disk(); return typed.every((l) => d.split('\n').some((x) => x.trim() === l)) }, 8000)
        expect(parseDocument(await disk()).errors).toEqual([])
        expect(settings.problem).toBeNull()
        await settings.unset('files.autosave', 'device')
        await settings.unset('comments.step', 'device')
    }, 180_000)

    it('takes a choice in when a new line is typed right after its own line (no newline at the file’s end)', async () => {
        const { settings, code, disk, path, persistence, quiet, slow } = await slowSettingsFile()
        await settings.set('files.autosave', false)
        // The file as a person left it: its last line the key's, no newline.
        code.focus()
        await userEvent.keyboard('{Control>}a{/Control}{Backspace}')
        await userEvent.keyboard('files:{Enter}  autosave: false')
        await userEvent.keyboard('{Control>}s{/Control}')
        await waitFor(async () => (await disk()).trimEnd().endsWith('autosave: false'), 4000)
        // Enter at its end and a line typed while "on" is written.
        code.focus()
        await userEvent.keyboard('{Control>}{End}{/Control}')
        // "On" written while the line is typed, landing after its Enter.
        slow.hold(true)
        const on = settings.set('files.autosave', true)
        const keys = '\n# typed right after it'
        for (let i = 0; i < keys.length; i++) {
            if (i >= 2) slow.release()
            await userEvent.keyboard(keys[i] === '\n' ? '{Enter}' : keys[i])
        }
        await drain(slow, on)
        slow.hold(false)
        // (Was a 600 ms sleep: the choice's write and the view's taking it
        // in done.)
        await quiet()
        const view = code.state.doc.toString()
        expect(view).toMatch(/autosave: true/)
        expect(view.split('\n').map((l: string) => l.trim())).toContain('# typed right after it')
        // Saved: the choice stays, the line with it.
        code.focus()
        await userEvent.keyboard('{Control>}s{/Control}')
        await waitFor(async () => (await disk()).includes('# typed right after it'), 4000)
        expect(await disk()).toMatch(/autosave: true/)
        await waitFor(() => settings.get('files.autosave') === true, 3000)
        void path
        void persistence
        await settings.unset('files.autosave', 'device')
    }, 30_000)

    it('flips at once and keeps the last of two presses within 100 ms (F2), and says when a choice cannot be written', async () => {
        const { editor, settings, persistence, code, disk, slow } = await slowSettingsFile()
        expect(settings.get('files.autosave')).toBe(true)
        // Two presses of the switch, each reading the state the last left.
        slow.hold(true)
        const first = setAutosave(editor, !persistence.autoSave())
        expect(settings.get('files.autosave')).toBe(false)
        // The second press while the first's write is on the disk (was 60
        // ms of the clock: "within 100 ms").
        await waitFor(() => slow.held() > 0, 2000, 5)
        const second = setAutosave(editor, !persistence.autoSave())
        expect(settings.get('files.autosave')).toBe(true)
        await drain(slow, Promise.all([first, second]))
        slow.hold(false)
        expect(settings.get('files.autosave')).toBe(true)
        expect(await disk()).toMatch(/autosave: true/)
        // A file that does not parse takes no choice: nothing written, the
        // setting back as it was, the reason said in the field.
        code.focus()
        await userEvent.keyboard('{Control>}{End}{/Control}{Enter}files: [[')
        await userEvent.keyboard('{Control>}s{/Control}')
        await waitFor(async () => (await disk()).includes('files: ['), 4000)
        await settings.set('files.autosave', false)
        expect(settings.problem).toMatch(/not saved/i)
        await waitFor(() => /not saved/i.test(settings.trouble()?.message ?? ''), 2000)
        expect(await disk()).toContain('files: [')
        // Never stuck: the palette repairs it (the text to a .bak, the file
        // afresh), and the switch works again.
        // (This editor has no toolbar: the command is run as the palette runs it.)
        const repair = paletteCommands().find((c) => c.title === 'Repair the settings file')!
        expect(repair.when?.(editor as never)).toBe(true)
        repair.command({ editor } as never)
        await waitFor(async () => parseDocument(await disk()).errors.length === 0, 5000)
        expect(settings.problem).toBeNull()
        await waitFor(() => !settings.trouble(), 2000)
        await settings.set('files.autosave', false)
        expect(settings.problem).toBeNull()
        await waitFor(async () => /autosave: false/.test(await disk()), 3000)
        await waitFor(() => /autosave: false/.test(code.state.doc.toString()), 3000)
    }, 30_000)

    it('says at once when the settings file is saved broken, and refuses a choice then (H1)', async () => {
        const { container, settings, persistence } = await open({ 'Note.md': NOTE })
        const path = (await settings.config!.ensure('device'))!
        await persistence.loadFile(path)
        await waitFor(() => !!persistence.codeView, 4000)
        const code = persistence.codeView!
        // `foo: [`, the `]` CodeMirror closes it with taken out, saved.
        code.focus()
        await userEvent.keyboard('{Control>}{End}{/Control}{Enter}foo: [[')
        if (code.state.doc.toString().endsWith(']')) await userEvent.keyboard('{Delete}')
        await userEvent.keyboard('{Control>}s{/Control}')
        await waitFor(() => /Settings file not read/.test(settings.trouble()?.message ?? ''), 3000)
        await waitFor(() => /Settings file not read/.test(container.querySelector('.cm-search-results')?.textContent ?? ''), 2000)
        // A choice now: refused at once, the setting as it was.
        const was = settings.get('files.autosave')
        await settings.set('files.autosave', !was)
        expect(settings.get('files.autosave')).toBe(was)
        expect(settings.problem).toMatch(/not saved/i)
    }, 20_000)

    it('repairs a broken settings file keeping its comment and keys, and opens a broken one with the values last read well (H2)', async () => {
        const { container, vault, settings, persistence } = await open({ 'Note.md': NOTE })
        const path = (await settings.config!.ensure('device'))!
        await settings.set('files.autosave', false, 'device')
        await vault.fs.writeFile(path, '# mine: keep me\nfiles:\n  autosave: false\n')
        await settings.config!.reload()
        await waitFor(async () => vault.fs.exists(path.replace(/[^/]+$/, (n) => `.${n}.good.json`)), 3000)
        // Saved broken, then a fresh editor on the vault (a reload).
        await vault.fs.writeFile(path, '# mine: keep me\nfiles:\n  autosave: false\nfoo: [\n')
        const box = createTestContainer('settings-h2')
        const editor = createEditor({ element: box, fs: { fs: vault.fs, filepath: 'Note.md', autoSave: true }, settings: { instance: 'h2', user: 'theo' } })
        created.push({ editor, container: box } as never)
        const fresh = settingsOf(editor)!
        await fresh.ready
        // Not the default: the value last read well.
        expect(fresh.file('device')).toBe(path)
        expect(fresh.get('files.autosave')).toBe(false)
        await waitFor(() => !!fresh.trouble(), 3000)
        // What the field says, as it says it (a status line that a later
        // press puts away).
        const seen: string[] = []
        const watch = new MutationObserver((records) => {
            for (const record of records) for (const node of record.addedNodes) seen.push(node.textContent ?? '')
        })
        watch.observe(box, { subtree: true, childList: true, characterData: true })
        await runCommand(box, 'repair', 'Repair the settings file')
        await waitFor(async () => !(await vault.fs.readFile(path)).includes('foo: ['), 3000)
        const text = await vault.fs.readFile(path)
        expect(text).toContain('# mine: keep me')
        expect(text).toMatch(/autosave: false/)
        expect(await vault.fs.readFile(`${path}.bak`)).toContain('foo: [')
        expect(fresh.get('files.autosave')).toBe(false)
        await waitFor(() => !fresh.trouble(), 2000)
        await waitFor(() => seen.some((t) => /\.bak/.test(t)), 2000)
        void container
        void persistence
        await fresh.unset('files.autosave', 'device')
    }, 20_000)

    it('writes the settings file’s unsaved edits when another file is opened, autosave off', async () => {
        const { editor, vault, settings, persistence } = await open({ 'Note.md': NOTE })
        await settings.set('files.autosave', false, 'device')
        const path = (await settings.config!.ensure('device'))!
        await persistence.loadFile(path)
        await waitFor(() => !!persistence.codeView, 4000)
        const code = persistence.codeView!
        await waitFor(() => /autosave: false/.test(code.state.doc.toString()), 4000)
        code.focus()
        await userEvent.keyboard('{Control>}{End}{/Control}{Enter}# left unsaved')
        // (Was a 900 ms sleep, past the autosave pause.) Idle: no save
        // scheduled or under way, so none is coming.
        await testingOf(editor)!.whenIdle()
        expect(await vault.fs.readFile(path)).not.toContain('# left unsaved')
        await persistence.loadFile('Note.md')
        await waitFor(async () => (await vault.fs.readFile(path)).includes('# left unsaved'), 3000)
        expect(await vault.fs.readFile(path)).toMatch(/autosave: false/)
        await settings.unset('files.autosave', 'device')
    })

    it('keeps the panel’s choices and the fold as settings; without settings, in this browser as before', async () => {
        const { container, vault, settings } = await open({ 'Note.md': NOTE, [COMMENT[0]]: COMMENT[1] })
        const margin = () => container.querySelector('.ezco-mde-comment-margin') as HTMLElement
        // Nothing beside the note until asked (the panel's default is off).
        await waitFor(() => !!margin()?.classList.contains('is-floating'), 3000)
        // Shown, and a list of its own, by the file.
        await vault.fs.mkdir('.settings/theo', { recursive: true })
        await vault.fs.writeFile('.settings/theo/global.yaml', 'comments:\n  panel: true\n  anchored: false\n')
        await waitFor(() => !!margin()?.classList.contains('is-panel'), 3000)
        // Anchored by the file: the panel becomes a column, level with the text.
        await vault.fs.writeFile('.settings/theo/global.yaml', 'comments:\n  panel: true\n  anchored: true\n  step: 8\n')
        await waitFor(() => settings.get('comments.anchored') === true, 3000)
        await waitFor(() => !margin().classList.contains('is-panel') && !margin().classList.contains('is-floating'), 3000)
        expect(getComputedStyle(margin()).getPropertyValue('--ezco-mde-comment-step').trim()).toBe('8px')
        // Put away from the file: nothing beside the note.
        await vault.fs.writeFile('.settings/theo/global.yaml', 'comments:\n  anchored: true\n  panel: false\n')
        await waitFor(() => margin().classList.contains('is-floating'), 3000)

        // Without settings, the choice is this browser's, as it was.
        const plain = await Vault.open(memoryVfs({ 'Note.md': NOTE, [COMMENT[0]]: COMMENT[1] }), { identity: 'theo' })
        const box = createTestContainer(`settings-${created.length}`)
        box.style.width = '1100px'
        const editor = createEditor({
            element: box,
            fs: { fs: plain.fs, filepath: 'Note.md' },
            comments: { author: 'theo', index: plain.comments, reactions: plain.reactions },
            settings: false,
        })
        created.push({ editor, container: box, vault: plain })
        expect(settingsOf(editor)).toBeNull()
        await waitFor(() => !!box.querySelector('.ezco-mde-comment-margin')?.classList.contains('is-floating'), 3000)
        editor.commands.toggleCommentsPanel()
        await waitFor(() => localStorage.getItem('ezco-mde-comments-panel') === 'column', 2000)
        expect(await plain.fs.exists('.settings')).toBe(false)
    })
})
