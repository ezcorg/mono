import { describe, expect, it } from 'vitest'
import { userEvent } from 'vitest/browser'
import * as A from '@automerge/automerge/slim'
import { deviceKey } from '@joinezco/vault'
import { frames, getMarkdownContent, waitFor } from '../../../test/utils'
import { harnessFor, type Person } from '../../../test/live/people'
import { settingsOf } from '../settings'
import { shareOf } from './share'
import { authorOf, hueOf, liveOf, liveSigner } from './live'
import { peersOf } from './status'
import { initLive } from './sync-plugin'

/**
 * The live status at the toolbar's end and the save indicator beside it,
 * as a person meets them: quiet until a share is open, the others as
 * circles, the detail by a press or Enter, the corner without a toolbar,
 * and a dot that says when the note is not saved.
 */

const { NOTE, person, shared, join, until, text } = harnessFor()

const part = (p: Person) => p.container.querySelector('.ezco-mde-live-status') as HTMLElement | null
const saveDot = (p: Person) => p.container.querySelector('.ezco-mde-save-dot') as HTMLElement | null
const shown = (el: HTMLElement | null) => !!el && !el.hidden && el.getBoundingClientRect().width > 0

describe('The live status', () => {
    it('is quiet until a share is open, then stands at the toolbar’s right end', async () => {
        const alice = await person('alice', { 'notes/plan.md': NOTE })
        await frames(3)
        expect(shown(part(alice))).toBe(false)
        expect(shown(saveDot(alice))).toBe(false)
        const end = alice.container.querySelector('.ezco-mde-chrome-end') as HTMLElement
        expect(getComputedStyle(end).display).toBe('none')
        await shareOf(alice.editor)!.make({ scope: 'note', rights: 'edit' })
        await waitFor(() => shown(part(alice)), 2000)
        // In the toolbar, at its right end, inside its height.
        const toolbar = alice.container.querySelector('.ezco-mde-toolbar') as HTMLElement
        expect(toolbar.contains(part(alice))).toBe(true)
        const bar = toolbar.getBoundingClientRect()
        const box = part(alice)!.getBoundingClientRect()
        const dot = saveDot(alice)!.getBoundingClientRect()
        expect(dot.right).toBeLessThanOrEqual(bar.right + 0.5)
        expect(bar.right - dot.right).toBeLessThan(20)
        expect(box.right).toBeLessThanOrEqual(dot.left + 0.5)
        expect(box.top).toBeGreaterThanOrEqual(bar.top - 0.5)
        expect(box.bottom).toBeLessThanOrEqual(bar.bottom + 0.5)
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

describe('The save indicator', () => {
    it('says unsaved with autosave off; “Save now” writes; the switch turns autosave on', async () => {
        const alice = await person('alice', { 'notes/plan.md': NOTE })
        await settingsOf(alice.editor)!.ready
        // With autosave on (the host's), typing shows nothing.
        alice.editor.commands.focus()
        alice.editor.commands.setTextSelection(alice.editor.state.doc.content.size - 1)
        await frames()
        for (const ch of ' quiet') {
            await userEvent.keyboard(ch)
            expect(shown(saveDot(alice))).toBe(false)
        }
        await waitFor(async () => (await alice.vault.fs.readFile('notes/plan.md')).includes('quiet'), 3000)
        expect(shown(saveDot(alice))).toBe(false)
        // Off (the reader's choice over the host's option).
        await settingsOf(alice.editor)!.set('files.autosave', false)
        await userEvent.keyboard(' kept')
        await waitFor(() => shown(saveDot(alice)), 2000)
        expect(saveDot(alice)!.dataset.state).toBe('dirty')
        expect(saveDot(alice)!.title).toBe('Unsaved changes · autosave off')
        await new Promise((resolve) => setTimeout(resolve, 800))
        expect(await alice.vault.fs.readFile('notes/plan.md')).not.toContain('kept')
        // Its menu: Save now.
        await userEvent.click(saveDot(alice)!)
        await waitFor(() => !!document.querySelector('.ezco-mde-save-menu'), 2000)
        const rows = () => [...document.querySelectorAll<HTMLElement>('.ezco-mde-save-menu .ezco-mde-context-menu-item')]
        expect(rows().map((r) => r.textContent)).toEqual(['Save now', 'Save as you type'])
        expect(rows()[1].getAttribute('aria-checked')).toBe('false')
        await userEvent.click(rows()[0])
        await waitFor(async () => (await alice.vault.fs.readFile('notes/plan.md')).includes('kept'), 3000)
        await waitFor(() => !shown(saveDot(alice)), 2000)
        // ⌘S writes too.
        alice.editor.commands.focus()
        await frames()
        await userEvent.keyboard(' more')
        await waitFor(() => shown(saveDot(alice)), 2000).catch(() => {
            throw new Error(JSON.stringify({ active: document.activeElement?.className, text: text(alice).slice(-40), dirty: (alice.editor.storage as any).persistence.dirty, hidden: saveDot(alice)?.hidden }))
        })
        await userEvent.keyboard('{Control>}s{/Control}')
        await waitFor(async () => (await alice.vault.fs.readFile('notes/plan.md')).includes('more'), 3000)
        // The switch: autosave on again.
        await userEvent.keyboard(' last')
        await waitFor(() => shown(saveDot(alice)), 2000)
        await userEvent.click(saveDot(alice)!)
        await waitFor(() => rows().length === 2, 2000)
        await userEvent.click(rows()[1])
        await waitFor(() => settingsOf(alice.editor)!.get('files.autosave') === true, 2000)
        await waitFor(async () => (await alice.vault.fs.readFile('notes/plan.md')).includes('last'), 3000)
        expect(getMarkdownContent(alice.editor)).toContain('quiet kept more last')
        await settingsOf(alice.editor)!.config!.unset('files.autosave', 'device')
        expect(text(alice)).toContain('last')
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
            await new Promise((resolve) => setTimeout(resolve, 800))
            expect(await vault.fs.readFile('note.md')).not.toContain('typed')
            const dot = container.querySelector('.ezco-mde-save-dot') as HTMLElement
            await waitFor(() => !dot.hidden, 2000).catch(() => {
                throw new Error(JSON.stringify({ dirty: (editor.storage as any).persistence.dirty, state: dot.dataset.state, title: dot.title, inDoc: dot.isConnected, text: editor.getText().slice(-20) }))
            })
            expect(dot.title).toBe('Unsaved changes · autosave off')
            // The reader's choice wins over it.
            await settingsOf(editor)!.set('files.autosave', true)
            expect(settingsOf(editor)!.get('files.autosave')).toBe(true)
            await userEvent.click(dot)
            await waitFor(() => !!document.querySelector('.ezco-mde-save-menu'), 2000)
            expect(document.querySelectorAll('.ezco-mde-save-menu .ezco-mde-context-menu-item')[1].getAttribute('aria-checked')).toBe('true')
            await userEvent.keyboard('{Escape}')
            await settingsOf(editor)!.config!.unset('files.autosave', 'device')
            expect(settingsOf(editor)!.get('files.autosave')).toBe(false)
        } finally {
            editor.destroy()
            container.remove()
            vault.close()
        }
    })
})
