// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest'
import { userEvent } from 'vitest/browser'
import * as A from '@automerge/automerge/slim'
import { deviceKey } from '@joinezco/vault'
import { frames, getMarkdownContent, waitFor } from '../../../test/utils'
import { harnessFor, type Person } from '../../../test/live/people'
import { settingsOf } from '../settings'
import { testingOf } from '../testing'
import { shareOf } from './share'
import { authorOf, hueOf, liveByDefault, liveChannel, liveOf, liveSigner } from './live'
import { peersOf } from './status'
import { paletteCommands } from '../commands/palette'
import { initLive } from './sync-plugin'

/**
 * The live status at the toolbar's end, as a person meets it: quiet until
 * a share is open, the others as circles, the detail by a press or Enter,
 * the corner without a toolbar; and saving without the save dot (removed
 * in mission 5: the palette's commands and ⌘S).
 */

const { NOTE, person, shared, join, until, text, beats } = harnessFor()

const part = (p: Person) => p.container.querySelector('.ezco-mde-live-status') as HTMLElement | null
const shown = (el: HTMLElement | null) => !!el && !el.hidden && el.getBoundingClientRect().width > 0

describe('The live status', () => {
    it('is quiet until a share is open, then stands beside the toolbar, outside it, after its field', async () => {
        const alice = await person('alice', { 'notes/plan.md': NOTE })
        await frames(3)
        expect(shown(part(alice))).toBe(false)
        // Nothing else stands there: the save dot is gone.
        expect(alice.container.querySelector('.ezco-mde-save-dot')).toBeNull()
        const end = alice.container.querySelector('.ezco-mde-chrome-end') as HTMLElement
        await shareOf(alice.editor)!.make({ scope: 'note', rights: 'edit' })
        await waitFor(() => shown(part(alice)), 2000)
        // Waiting for a peer: a hollow ring.
        const ring = getComputedStyle(part(alice)!.querySelector('.ezco-mde-live-dot')!)
        expect(ring.boxShadow).not.toBe('none')
        expect(ring.backgroundColor).toBe('rgba(0, 0, 0, 0)')
        // Not in the toolbar (the field is for input): right after it, in
        // its mount (no `toolbar.indicators` given).
        const toolbar = alice.container.querySelector('.ezco-mde-toolbar') as HTMLElement
        expect(toolbar.contains(part(alice))).toBe(false)
        expect(toolbar.nextElementSibling).toBe(end)
        expect(end.contains(part(alice))).toBe(true)
        const bar = toolbar.getBoundingClientRect()
        const box = part(alice)!.getBoundingClientRect()
        // Right of the pill, level with it.
        expect(box.left).toBeGreaterThanOrEqual(bar.right - 0.5)
        expect(box.top).toBeGreaterThanOrEqual(bar.top - 0.5)
        expect(box.bottom).toBeLessThanOrEqual(bar.bottom + 0.5)
        // In the page's order after the field: Tab from the field reaches it.
        const field = toolbar.querySelector('.cm-toolbar-input') as HTMLInputElement
        field.focus()
        await userEvent.keyboard('{Escape}')
        field.focus()
        await userEvent.tab()
        expect(document.activeElement).toBe(part(alice))
        expect(part(alice)!.dataset.state).toBe('waiting')
        expect(part(alice)!.title).toBe('waiting for a peer')
        // The footer line is gone.
        expect(alice.container.querySelector('.ezco-mde-sync-status')).toBeNull()
    })

    it('shows up to three of the others as circles in their hues, and “+N” past three', async () => {
        await initLive()
        const { alice, link } = await shared()
        const others: Person[] = []
        for (const name of ['bob', 'carol', 'dave', 'erin']) others.push(await join(name, link))
        await waitFor(() => peersOf(alice.editor).length === 4, 6000)
        await waitFor(() => part(alice)!.querySelectorAll('.ezco-mde-live-avatar').length === 3, 2000)
        const circles = [...part(alice)!.querySelectorAll<HTMLElement>('.ezco-mde-live-avatar')]
        for (const circle of circles) {
            const r = circle.getBoundingClientRect()
            expect(Math.round(r.width)).toBe(20)
            expect(Math.round(r.height)).toBe(20)
            expect(getComputedStyle(circle).borderRadius).toBe('50%')
            expect(circle.dataset.authorHue).toBe(String(hueOf(circle.dataset.author!)))
            expect(getComputedStyle(circle).backgroundColor).not.toMatch(/rgba\(0, 0, 0, 0\)|transparent/)
            expect(circle.title).toMatch(/· can edit$/)
            expect(circle.textContent!.length).toBe(2)
        }
        expect(part(alice)!.querySelector('.ezco-mde-live-more')!.textContent).toBe('+1')
        expect(others.map((p) => p.device.id)).toContain(circles[0].dataset.author)
    })

    it('opens its detail on Enter: who, what is shared, the state in words; Stop editing live from it', async () => {
        await initLive()
        const { alice, link } = await shared()
        const bob = await join('bob', link)
        await liveOf(alice.editor)!.start()
        await liveOf(bob.editor)!.start()
        await waitFor(() => liveOf(bob.editor)!.session!.ready, 6000)
        await waitFor(() => part(alice)!.dataset.state === 'synced' && part(alice)!.querySelectorAll('.ezco-mde-live-avatar').length === 1, 4000)
        part(alice)!.focus()
        await userEvent.keyboard('{Enter}')
        await waitFor(() => !!document.querySelector('.ezco-mde-live-pane'), 2000)
        const pane = document.querySelector('.ezco-mde-live-pane') as HTMLElement
        // The chrome's surface and face.
        expect(pane.classList.contains('ezco-mde-context-menu')).toBe(true)
        expect(getComputedStyle(pane.querySelector('.ezco-mde-live-pane-info')!).fontSize).toBe('13px')
        expect(pane.querySelector('.ezco-mde-live-pane-head')!.textContent).toBe('This note · yours')
        const row = pane.querySelector('.ezco-mde-live-person') as HTMLElement
        expect(row.querySelector('.ezco-mde-live-avatar')!.getAttribute('data-author')).toBe(bob.device.id)
        expect(row.querySelector('.ezco-mde-live-person-detail')!.textContent).toMatch(/^can edit · just now$/)
        expect(pane.querySelector('.ezco-mde-live-pane-sync')!.textContent).toMatch(/^synced with 1 peer( · .*)? · live · verified$/)
        expect(pane.textContent).not.toMatch(/[0-9a-f]{8}/)
        const items = [...pane.querySelectorAll('.ezco-mde-context-menu-item')].map((item) => item.textContent)
        expect(items[0]).toBe('Stop editing live')
        expect(items[1]).toContain('Show who wrote what')
        // The first row has the focus: Enter stops live mode.
        await waitFor(() => document.activeElement?.textContent === 'Stop editing live', 1000)
        await userEvent.keyboard('{Enter}')
        await waitFor(() => !liveOf(alice.editor)!.live, 3000)
        await waitFor(() => !document.querySelector('.ezco-mde-live-pane'), 1000)
        // The focus back in the note; opened again it offers to go live.
        await waitFor(() => alice.editor.view.hasFocus(), 1000)
        part(alice)!.focus()
        await userEvent.keyboard('{Enter}')
        await waitFor(() => document.querySelector('.ezco-mde-live-pane .ezco-mde-context-menu-item')?.textContent === 'Edit live', 2000)
        await userEvent.keyboard('{Escape}')
        await waitFor(() => !document.querySelector('.ezco-mde-live-pane'), 1000)
        expect(document.activeElement).toBe(part(alice))
    })

    it('takes Enter while the note goes live (the input held): its detail opens, nothing typed into the note', async () => {
        await initLive()
        const alice = await person('alice', { 'notes/plan.md': NOTE })
        await shareOf(alice.editor)!.make({ scope: 'note', rights: 'edit' })
        // Live mode's start held back (Automerge loading, the sidecar read)
        // until the test lets it go: the note's input is held meanwhile, as
        // in the second after "Share this note…".
        let go!: () => void
        const gate = new Promise<void>((resolve) => (go = resolve))
        const live = liveOf(alice.editor)!
        const start = live.start
        live.start = () => gate.then(() => start())
        const going = liveByDefault(alice.editor)
        await waitFor(() => shown(part(alice)), 2000)
        const before = text(alice)
        part(alice)!.focus()
        await userEvent.keyboard('{Enter}')
        // The button had the key: its detail is open.
        await waitFor(() => !!document.querySelector('.ezco-mde-live-pane'), 2000)
        await userEvent.keyboard('{Escape}')
        await waitFor(() => !document.querySelector('.ezco-mde-live-pane'), 1000)
        go()
        expect(await going).toBeNull()
        await waitFor(() => !!live.session?.ready && !testingOf(alice.editor)!.state().file.held, 4000)
        await testingOf(alice.editor)!.whenIdle()
        expect(text(alice)).toBe(before)
    })

    it('counts a connection never heard from only within the liveness window', async () => {
        // A holder of the share connects on its live channel and never says
        // a word (a page that hangs as it connects; a connection its other
        // end dropped unheard). It once counted as here for ever: a hung
        // peer was never dropped under the fast windows.
        await initLive()
        const timing = { live: { pause: 50, heartbeat: 100, liveFor: 400 } }
        const alice = await person('alice', { 'notes/plan.md': NOTE }, 'notes/plan.md', timing)
        const link = await shareOf(alice.editor)!.make({ scope: 'note', rights: 'edit' })
        await liveOf(alice.editor)!.start()
        // Carol joins the share (her grant reaches Alice) but not live mode.
        const carol = await person('carol', {}, 'notes/plan.md', timing)
        await shareOf(carol.editor)!.open(link)
        await waitFor(() => text(carol).includes('First paragraph.'), 5000)
        const carolKey = shareOf(carol.editor)!.state!.share.device.id
        await waitFor(() => shareOf(alice.editor)!.state!.share.auth.all().some((r) => r.kind === 'grant' && r.subject === carolKey), 5000)
        // Her live connection, silent.
        const silent = await carol.transport.connect(alice.transport.address, liveChannel(shareOf(alice.editor)!.state!.share.id))
        expect(silent.remote).toBe(alice.device.id)
        await waitFor(() => liveOf(alice.editor)!.people().some((p) => p.key === carolKey), 3000)
        expect(liveOf(alice.editor)!.people().find((p) => p.key === carolKey)!.seen).toBeNull()
        // Past the liveness window, counted in Alice's heartbeats.
        await beats(alice, 7)
        expect(liveOf(alice.editor)!.people().map((p) => p.key)).not.toContain(carolKey)
        silent.close?.()
    })

    it('says a provenance problem in the danger colour, and in the detail', async () => {
        await initLive()
        const { alice } = await shared()
        await liveOf(alice.editor)!.start()
        await waitFor(() => liveOf(alice.editor)!.session!.ready, 3000)
        // Mallory's change, signed, with no grant.
        const mallory = deviceKey()
        const history = A.applyChanges(A.init<any>(), liveOf(alice.editor)!.session!.save().map((c) => c.bytes))[0]
        const forged = A.change(A.clone(history, { author: authorOf(mallory.id) } as any), { message: `auth:${shareOf(alice.editor)!.state!.share.auth.head()}` }, (d: any) => A.splice(d, ['text'], 8, 0, 'FORGED '))
        const bytes = A.getLastLocalChange(forged)!
        const hash = A.decodeChange(bytes).hash
        const signature = await liveSigner(mallory).sign(new Uint8Array(hash.match(/../g)!.map((pair) => parseInt(pair, 16))))
        const { port1, port2 } = new MessageChannel()
        liveOf(alice.editor)!.session!.connect(port1)
        port2.postMessage({ v: 1, doc: 'plan-1', t: 'changes', changes: [{ bytes, signature }] })
        await waitFor(() => part(alice)!.dataset.state === 'problem', 3000)
        const dot = part(alice)!.querySelector('.ezco-mde-live-dot') as HTMLElement
        const danger = getComputedStyle(document.documentElement).getPropertyValue('--ezco-mde-danger').trim()
        const probe = document.createElement('span')
        probe.style.color = danger
        document.body.append(probe)
        expect(getComputedStyle(dot).backgroundColor).toBe(getComputedStyle(probe).color)
        probe.remove()
        await userEvent.click(part(alice)!)
        await waitFor(() => !!document.querySelector('.ezco-mde-live-pane-warning'), 2000)
        expect(document.querySelector('.ezco-mde-live-pane-warning')!.textContent).toContain('provenance broken')
        await userEvent.keyboard('{Escape}')
    })

    it('stands where the host mounts it (`toolbar.indicators`), right of the field in a title bar, and goes when there is nothing to say', async () => {
        // A title bar as the demo's: the field's mount flows, the
        // indicators' mount after it, a control at the end.
        const bar = document.createElement('div')
        bar.style.cssText = 'display: flex; align-items: center; gap: 12px; width: 700px; height: 40px;'
        const fieldMount = document.createElement('div')
        fieldMount.style.cssText = 'flex: 1 1 0; min-width: 0; max-width: 360px; margin: 0 auto; display: flex;'
        const indicators = document.createElement('div')
        indicators.style.display = 'contents'
        const control = document.createElement('button')
        control.textContent = 'Theme'
        bar.append(fieldMount, indicators, control)
        document.body.append(bar)
        const alice = await person('alice', { 'note.md': '# Plan\n\nText.' }, 'note.md', {
            toolbar: { mount: () => fieldMount, autoHide: false, indicators: { mount: () => indicators } },
        })
        const { editor, vault, container } = alice
        void container
        try {
            await frames(3)
            await settingsOf(editor)!.ready
            await settingsOf(editor)!.set('files.autosave', false)
            const slot = () => indicators.querySelector('.ezco-mde-chrome-end') as HTMLElement | null
            const status = () => container.ownerDocument.querySelector('.ezco-mde-live-status') as HTMLElement | null
            const fieldBefore = fieldMount.getBoundingClientRect()
            // Nothing to say: nothing there (the save dot that stood there
            // whenever a file was open is gone).
            expect(container.ownerDocument.querySelector('.ezco-mde-save-dot')).toBeNull()
            // Something to say (the host asks for the status): in the host's
            // place, right of the field and inside the bar's height.
            shareOf(editor)!.options!.status = true
            ;(shareOf(editor) as unknown as { notify(): void }).notify()
            await waitFor(() => shown(status()) && !!slot(), 2000)
            const part = status()!
            expect(slot()!.contains(part)).toBe(true)
            expect(fieldMount.contains(part)).toBe(false)
            const field = fieldMount.getBoundingClientRect()
            const box = part.getBoundingClientRect()
            const barBox = bar.getBoundingClientRect()
            expect(box.left).toBeGreaterThanOrEqual(field.right)
            expect(box.right).toBeLessThanOrEqual(control.getBoundingClientRect().left)
            expect(box.top).toBeGreaterThanOrEqual(barBox.top)
            expect(box.bottom).toBeLessThanOrEqual(barBox.bottom)
            // The field gave it room (it flows) and never sits under it.
            expect(field.width).toBeLessThanOrEqual(fieldBefore.width)
            // After the field in the keys' order.
            ;(fieldMount.querySelector('.cm-toolbar-input') as HTMLInputElement).focus()
            await userEvent.tab()
            expect(document.activeElement).toBe(part)
            // ⌘S with the focus there (outside the editor's root): written,
            // not the browser's Save Page.
            editor.commands.focus('end')
            await frames(2)
            await userEvent.keyboard(' typed')
            await waitFor(() => testingOf(editor)!.state().save?.state === 'dirty', 2000)
            part.focus()
            await userEvent.keyboard('{Control>}s{/Control}')
            await waitFor(async () => (await vault.fs.readFile('note.md')).includes('typed'), 3000)
            // And with the focus in the toolbar's field.
            editor.commands.focus('end')
            await frames(2)
            await userEvent.keyboard(' more')
            ;(fieldMount.querySelector('.cm-toolbar-input') as HTMLInputElement).focus()
            await userEvent.keyboard('{Control>}s{/Control}')
            await waitFor(async () => (await vault.fs.readFile('note.md')).includes('more'), 3000)
            await waitFor(() => testingOf(editor)!.state().save?.state === 'saved', 3000)
        } finally {
            await settingsOf(editor)!.config!.unset('files.autosave', 'device')
            bar.remove()
        }
    })

    it('without a toolbar, stands quiet in the note’s top right corner', async () => {
        const alice = await person('alice', { 'notes/plan.md': NOTE }, 'notes/plan.md', { toolbar: false })
        await shareOf(alice.editor)!.make({ scope: 'note', rights: 'edit' })
        await waitFor(() => shown(part(alice)), 2000)
        const corner = part(alice)!.parentElement as HTMLElement
        expect(corner.classList.contains('is-corner')).toBe(true)
        const host = alice.editor.view.dom.parentElement!
        expect(corner.parentElement).toBe(host)
        const c = corner.getBoundingClientRect()
        const h = host.getBoundingClientRect()
        expect(Math.abs(c.right - h.right)).toBeLessThan(2)
        expect(c.top - h.top).toBeLessThan(8)
    })

    it('shows always when the host asks (`share.status`)', async () => {
        const alice = await person('alice', { 'notes/plan.md': NOTE })
        expect(shown(part(alice))).toBe(false)
        shareOf(alice.editor)!.options!.status = true
        ;(shareOf(alice.editor) as unknown as { notify(): void }).notify()
        await waitFor(() => shown(part(alice)), 2000)
        expect(part(alice)!.title).toBe('not shared')
        // Neutral: nothing shared, nothing synced.
        expect(part(alice)!.dataset.state).toBe('idle')
    })
})

describe('Saving, without the save dot', () => {
    it('with autosave off: unsaved until ⌘S or the palette’s Save; the palette turns autosave on', async () => {
        const alice = await person('alice', { 'notes/plan.md': NOTE })
        await settingsOf(alice.editor)!.ready
        const save = () => testingOf(alice.editor)!.state().save
        const command = (title: string) => paletteCommands().find((c) => c.title === title)!
        const run = (title: string) => {
            const c = command(title)
            expect(c.when?.(alice.editor as never)).toBe(true)
            c.command({ editor: alice.editor } as never)
        }
        alice.editor.commands.focus()
        alice.editor.commands.setTextSelection(alice.editor.state.doc.content.size - 1)
        await frames()
        // Off (the reader's choice over the host's option), from the palette.
        run('Stop saving as you type')
        await waitFor(() => settingsOf(alice.editor)!.get('files.autosave') === false, 2000)
        alice.editor.commands.focus()
        await userEvent.keyboard(' kept')
        await waitFor(() => save()?.state === 'dirty', 2000)
        expect(save()?.autosave).toBe(false)
        // Idle: no save scheduled or under way, so none is coming.
        await testingOf(alice.editor)!.whenIdle()
        expect(await alice.vault.fs.readFile('notes/plan.md')).not.toContain('kept')
        // The palette's Save writes.
        run('Save')
        await waitFor(async () => (await alice.vault.fs.readFile('notes/plan.md')).includes('kept'), 3000)
        await waitFor(() => save()?.state === 'saved', 2000)
        // ⌘S writes too.
        alice.editor.commands.focus()
        await frames()
        await userEvent.keyboard(' more')
        await waitFor(() => save()?.state === 'dirty', 2000)
        await userEvent.keyboard('{Control>}s{/Control}')
        await waitFor(async () => (await alice.vault.fs.readFile('notes/plan.md')).includes('more'), 3000)
        // The switch: autosave on again, the edits waiting written with it.
        await userEvent.keyboard(' last')
        await waitFor(() => save()?.state === 'dirty', 2000)
        run('Save as you type')
        await waitFor(() => settingsOf(alice.editor)!.get('files.autosave') === true, 2000)
        await waitFor(async () => (await alice.vault.fs.readFile('notes/plan.md')).includes('last'), 3000)
        expect(getMarkdownContent(alice.editor)).toContain('kept more last')
        await settingsOf(alice.editor)!.config!.unset('files.autosave', 'device')
        await until([], () => true)
    })

    it('reports the host’s `fs.autoSave` as the setting’s value until the reader chooses', async () => {
        const off = await person('alice', { 'notes/plan.md': NOTE })
        // (The harness' editor writes as it goes: the host's `autoSave: true`.)
        await settingsOf(off.editor)!.ready
        expect(settingsOf(off.editor)!.get('files.autosave')).toBe(true)
        const { Vault } = await import('@joinezco/vault')
        const { memoryVfs } = await import('@joinezco/storage')
        const { createEditor } = await import('../index')
        const vault = await Vault.open(memoryVfs({ 'note.md': '# Plan\n\nText.' }))
        const container = document.createElement('div')
        document.body.append(container)
        const editor = createEditor({ element: container, fs: { fs: vault.fs, filepath: 'note.md', autoSave: false } })
        try {
            await frames(3)
            await settingsOf(editor)!.ready
            // The host's option is what `get` says, and what is in effect.
            expect(settingsOf(editor)!.get('files.autosave')).toBe(false)
            editor.commands.focus('end')
            await userEvent.keyboard(' typed')
            // (Was an 800 ms sleep, past autosave's pause.) Idle: no save
            // scheduled or under way, so none is coming.
            await testingOf(editor)!.whenIdle()
            expect(testingOf(editor)!.state().file.saving).toBe(false)
            expect(await vault.fs.readFile('note.md')).not.toContain('typed')
            expect(testingOf(editor)!.state().save).toEqual({ state: 'dirty', autosave: false })
            // The reader's choice wins over it.
            await settingsOf(editor)!.set('files.autosave', true)
            expect(settingsOf(editor)!.get('files.autosave')).toBe(true)
            expect(testingOf(editor)!.state().save?.autosave).toBe(true)
            await settingsOf(editor)!.config!.unset('files.autosave', 'device')
            expect(settingsOf(editor)!.get('files.autosave')).toBe(false)
        } finally {
            editor.destroy()
            container.remove()
            vault.close()
        }
    })
})
