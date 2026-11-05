// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, afterEach } from 'vitest'
import { userEvent } from 'vitest/browser'
import { decodeChange } from '@automerge/automerge/slim'
import { waitFor } from '../../../test/utils'
import { harnessFor } from '../../../test/live/people'
import { after } from '../../../test/fixtures/live-edits'
import { persistenceOf } from '../extensions/filesystem'
import { liveOf } from './live'
import { shareOf } from './share'
import { initLive } from './sync-plugin'

/**
 * The holes the review found in the grant boundary (5b), kept as tests:
 * a fence naming a file outside the share (H1), a comment on another note
 * of the same name (H2), the last words before another share is opened
 * (H3). Every `MessagePort.postMessage` in the page is recorded (the memory
 * network is MessageChannels), so a secret in any of them left its editor.
 */

const { NOTE, person, until, text, quiet } = harnessFor()


const posted: string[] = []
const original = MessagePort.prototype.postMessage
function render(value: unknown, depth = 0): string {
    if (depth > 8) return ''
    if (value instanceof Uint8Array) {
        let out = ''
        try {
            out += JSON.stringify(decodeChange(value).ops)
        } catch {
            /* not a change */
        }
        out += new TextDecoder('latin1').decode(value)
        return out
    }
    if (value instanceof ArrayBuffer) return render(new Uint8Array(value), depth + 1)
    if (Array.isArray(value)) return value.map((v) => render(v, depth + 1)).join('|')
    if (value && typeof value === 'object') return Object.entries(value).map(([k, v]) => `${k}:${render(v, depth + 1)}`).join(',')
    return String(value)
}
MessagePort.prototype.postMessage = function (this: MessagePort, message: unknown, ...rest: any[]) {
    try {
        posted.push(render(message))
    } catch {
        /* ignore */
    }
    return (original as any).call(this, message, ...rest)
} as any
afterEach(() => {
    posted.length = 0
})
// A language server's messages (JSON-RPC to a worker in this page: the
// host's block opens its own file there) are not a peer's.
const leaked = (secret: string) => posted.filter((m) => m.includes(secret) && !m.startsWith('jsonrpc:'))

// Each failed on wip/live-boundary at 0b1692f.
describe('The grant boundary’s holes', () => {
    it('H1 a fence named by a file outside the share: its text reaches no peer (live channel or file)', async () => {
        const note = ['---', 'id: plan-1', '---', '', '# Plan', '', 'First paragraph.', '', '```notes/secret.ts', '```', '', 'Second paragraph.'].join('\n')
        await initLive()
        const alice = await person('alice', { 'notes/plan.md': note, 'notes/secret.ts': 'const FENCESECRET = 42\n' })
        // (Was an 800 ms sleep: the note loaded, its block reading its file.)
        await quiet([alice])
        const link = await shareOf(alice.editor)!.make({ scope: 'note', rights: 'edit' })
        expect(shareOf(alice.editor)!.state!.share.metadata.paths).not.toContain('notes/secret.ts')
        const bob = await person('bob')
        await shareOf(bob.editor)!.open(link)
        await waitFor(() => text(bob).includes('First paragraph.'), 5000)
        await liveOf(alice.editor)!.start()
        await liveOf(bob.editor)!.start()
        await waitFor(() => !!liveOf(bob.editor)!.session?.ready, 6000)
        // (Was an 800 ms sleep: whatever going live sends has arrived.)
        await quiet([alice, bob])
        await until([alice, bob], () => true)
        expect(leaked('FENCESECRET').map((m) => m.slice(0, 600))).toEqual([])
        expect(text(bob)).not.toContain('FENCESECRET')
        // The note's fence body empty on both sides; the host's block still
        // shows its file (read from the file), the peer's is empty and
        // read-only.
        const body = (p: { editor: any }) => { let out: string | null = null; p.editor.state.doc.descendants((n: any) => { if (n.attrs?.file === 'notes/secret.ts') out = n.textContent; return true }); return out }
        expect(body(alice)).toBe('')
        expect(body(bob)).toBe('')
        await waitFor(() => (alice.container.querySelector('.cm-content')?.textContent ?? '').includes('FENCESECRET'), 4000)
        const peerBlock = bob.container.querySelector('.cm-content') as HTMLElement
        expect(peerBlock.textContent ?? '').not.toContain('FENCESECRET')
        expect(peerBlock.getAttribute('contenteditable')).toBe('false')
        await liveOf(alice.editor)!.stop()
        // (Was an 800 ms sleep: the note saved as it is after live mode.)
        await quiet([alice])
        expect(await alice.vault.fs.readFile('notes/plan.md')).not.toContain('FENCESECRET')
        // And the file itself untouched.
        expect(await alice.vault.fs.readFile('notes/secret.ts')).toBe('const FENCESECRET = 42\n')
    }, 40_000)

    it('H2 a comment on an ungranted note with the shared note\'s file name does not replicate', async () => {
        await initLive()
        const secretNote = ['---', 'id: docs-plan', '---', '', '# Docs plan', '', 'Secret plan words here.'].join('\n')
        const alice = await person('alice', { 'notes/plan.md': NOTE, 'docs/plan.md': secretNote }, 'notes/plan.md', { comments: { author: 'alice' } } as any)
        const link = await shareOf(alice.editor)!.make({ scope: 'note', rights: 'comment' })
        const bob = await person('bob')
        await shareOf(bob.editor)!.open(link)
        await waitFor(() => text(bob).includes('First paragraph.'), 5000)
        await persistenceOf(alice.editor)!.loadFile('docs/plan.md')
        await waitFor(() => text(alice).includes('Secret plan words'), 3000)
        const at = after(alice.editor, 'Secret plan words')
        alice.editor.commands.setTextSelection({ from: at - 'Secret plan words'.length, to: at })
        expect((alice.editor.commands as any).addComment({ body: 'COMMENTSECRET on the unshared docs/plan' })).toBe(true)
        const store = [...bob.stores.values()][0]
        // (Was a 3 s sleep: the comment written and the share's sync done,
        // so anything it would replicate has reached Bob's store.)
        await quiet([alice, bob])
        // Written beside the note it is about, by its path.
        await waitFor(async () => (await alice.vault.fs.readDir('comments/docs/plan').catch(() => [])).length > 0, 3000)
        let all = ''
        const walkStore = async (dir: string) => {
            for (const [name, type] of await store.readDir(dir).catch(() => [] as [string, number][])) {
                const path = dir ? `${dir}/${name}` : name
                if (type === 2) await walkStore(path)
                else all += path + '\n' + (await store.readFile(path).catch(() => ''))
            }
        }
        await walkStore('')
        // The walk saw the shared note (so it walked the store at all).
        expect(all).toContain('notes/plan.md')
        expect(all).not.toContain('COMMENTSECRET')
        expect(all).not.toContain('Secret%20plan%20words')
        expect(all).not.toContain('docs/plan')
    }, 40_000)

    it('H3 words typed just before another share is opened over the live note reach the peer', async () => {
        await initLive()
        const alice = await person('alice', { 'notes/plan.md': NOTE })
        const link = await shareOf(alice.editor)!.make({ scope: 'note', rights: 'edit' })
        const bob = await person('bob')
        await shareOf(bob.editor)!.open(link)
        await waitFor(() => text(bob).includes('First paragraph.'), 5000)
        await liveOf(alice.editor)!.start()
        await liveOf(bob.editor)!.start()
        await waitFor(() => !!liveOf(bob.editor)!.session?.ready && liveOf(bob.editor)!.session!.peers().length > 0, 6000)
        const carolNote = ['---', 'id: carols-1', '---', '', '# Plan Carol', '', 'CAROLWORDS here.'].join('\n')
        const carol = await person('carol', { 'notes/carol.md': carolNote }, 'notes/carol.md')
        const carolLink = await shareOf(carol.editor)!.make({ scope: 'note', rights: 'edit' })
        await userEvent.click(alice.editor.view.dom.querySelector('p')!)
        await userEvent.keyboard('{End} LASTWORDS')
        await shareOf(alice.editor)!.open(carolLink)
        await waitFor(() => text(alice).includes('CAROLWORDS'), 5000)
        await until([bob], () => text(bob).includes('LASTWORDS'), 5000)
    }, 40_000)

    it('H4 a fence naming a file outside the share, typed while live: its text reaches no peer', async () => {
        await initLive()
        const alice = await person('alice', { 'notes/plan.md': NOTE, 'notes/secret.ts': 'const TYPEDSECRET = 7\n' })
        const link = await shareOf(alice.editor)!.make({ scope: 'note', rights: 'edit' })
        const bob = await person('bob')
        await shareOf(bob.editor)!.open(link)
        await waitFor(() => text(bob).includes('First paragraph.'), 5000)
        await liveOf(alice.editor)!.start()
        await liveOf(bob.editor)!.start()
        await waitFor(() => !!liveOf(bob.editor)!.session?.ready && liveOf(bob.editor)!.session!.peers().length > 0, 6000)
        // Alice types the fence with real keys at the note's end.
        await userEvent.click([...alice.editor.view.dom.querySelectorAll('p')].pop()!)
        await userEvent.keyboard('{End}{Enter}')
        await userEvent.keyboard('```notes/secret.ts')
        // The fence's field offers the file (its search), then Enter opens it.
        await waitFor(() => [...alice.container.querySelectorAll('.cm-search-result-label')].some((row) => row.textContent?.trim() === 'notes/secret.ts'), 8000)
        await userEvent.keyboard('{Enter}')
        await waitFor(() => (alice.container.querySelector('.cm-content')?.textContent ?? '').includes('TYPEDSECRET'), 8000).catch(() => {
            throw new Error(`the host's block: ${alice.container.querySelector('.cm-content')?.textContent} md: ${text(alice).slice(-80)}`)
        })
        // (Was a 1.5 s sleep: the fence's file read and anything it sends
        // arrived.)
        await quiet([alice, bob])
        await until([alice, bob], () => text(bob).includes('notes/secret.ts') || true)
        expect(leaked('TYPEDSECRET').map((m) => m.slice(0, 300))).toEqual([])
        expect(text(bob)).not.toContain('TYPEDSECRET')
        expect(text(alice)).not.toContain('TYPEDSECRET')
        // The host's note keeps its fence named (its body empty), and so
        // does the peer's: sharing does not unname the host's fence.
        const md = (p: { editor: any }) => p.editor.storage.markdown.getMarkdown() as string
        await waitFor(() => /```notes\/secret\.ts\n```/.test(md(alice)), 8000).catch(() => {
            throw new Error(`host md: ${JSON.stringify(md(alice).slice(-80))}`)
        })
        await until([alice, bob], () => /```notes\/secret\.ts\n```/.test(md(bob)))
        // Typing on in the note leaves the file as it is.
        await userEvent.click(alice.editor.view.dom.querySelector('p')!)
        await userEvent.keyboard('{End} more')
        // (Was a 1 s sleep: the typing a change, the note and the fence's
        // files written.)
        await quiet([alice, bob])
        expect(await alice.vault.fs.readFile('notes/secret.ts')).toBe('const TYPEDSECRET = 7\n')
        expect(leaked('TYPEDSECRET').map((m) => m.slice(0, 300))).toEqual([])
    }, 40_000)
})

