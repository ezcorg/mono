// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest'
import { memoryVfs } from '@joinezco/storage'
import type { EditorHost, Inference, TerminalHandle } from '@joinezco/markdown-editor'
import { Failed, Refused, type Transport } from '@joinezco/icanhaz-web'
import { chooseHost, type ChooseOptions } from './choose'
import { memoryChoice, type HostChoice } from './choice'
import type { DaemonFunctions } from './daemon-host'
import { HostError, type DaemonLink, type GrantKind, type Probe } from './link'

// ==============================================================================
// A daemon and a platform, as fakes that remember what was asked of them
// ==============================================================================

const NOTES = '/home/ada/Documents/notes'

interface Fake {
    link: DaemonLink
    functions: () => DaemonFunctions
    /** Every grant asked for, in order. */
    asked: GrantKind[]
    /** What the daemon answers a grant with: a token, or a throw. */
    answer: Partial<Record<GrantKind, () => string>>
    /** Where the daemon keeps its files. */
    root: string
    /** Set false: the files' grant is revoked. Set to throw: it is gone. */
    alive: () => boolean
    /** Set: every read of the mounted files fails with it, as a mount
     *  whose grant or daemon went does. */
    broken: Error | null
    /** Whether what was mounted at start still answers (false: the daemon
     *  was started again and forgot it, though the grant lives). */
    mounted: () => boolean
    probes: number
    connects: number
}

function daemon(over: { probe?: Probe; root?: string } = {}): Fake {
    const fake: Fake = {
        asked: [],
        answer: {},
        root: over.root ?? '/home/ada/Documents',
        alive: () => true,
        broken: null,
        mounted: () => true,
        probes: 0,
        connects: 0,
        link: {
            label: 'icanhaz on this computer',
            asker: 'notes-app',
            proof: async () => 'Its key is ab12-cd34',
            async probe() {
                fake.probes++
                return over.probe ?? { there: true }
            },
            async connect() {
                fake.connects++
                return {} as Transport
            },
            async grant(kind, _reason, options) {
                fake.asked.push(kind)
                const answer = fake.answer[kind]
                return answer ? answer() : `${kind}:${options?.path ?? ''}`
            },
            async release() {},
            // Plain path arithmetic is enough for a fake.
            async within(root, folder) {
                if (folder === root) return ''
                return folder.startsWith(`${root}/`) ? folder.slice(root.length + 1) : null
            },
        },
        functions: () => ({
            async mount() {
                const files = memoryVfs({ '/hello.md': 'on the daemon\n' })
                return {
                    ...files,
                    async readFile(path: string) {
                        if (fake.broken) throw fake.broken
                        return files.readFile(path)
                    },
                }
            },
            alive: async () => fake.alive(),
            mounted: async () => fake.mounted(),
            // A grant is rooted at the daemon's root plus the path asked for.
            root: async (grant) => `${fake.root}${grant.split(':')[1] === '/' ? '' : grant.split(':')[1]}`.replace(/\/$/, ''),
            shell: async () => ({ onOutput() {}, onExit() {}, write() {}, resize() {}, close() {} }) as TerminalHandle,
            model: (grant): Inference => ({
                async *complete() {
                    await grant()
                    yield { type: 'text', text: 'from the daemon' }
                },
            }),
        }),
    }
    return fake
}

/** The platform's own host, counting how often it was made. */
function platform() {
    const made = { count: 0 }
    const host = (): EditorHost => {
        made.count++
        return { label: 'This computer', fs: memoryVfs({ '/hello.md': 'on this computer\n' }) }
    }
    return { host, made }
}

function setup(choice: HostChoice | null, fake: Fake | null, over: Partial<ChooseOptions> = {}) {
    const own = platform()
    const store = memoryChoice(choice)
    const restarts = { count: 0 }
    const waited: string[] = []
    /** The questions asked over the window: what was said, and its buttons. */
    const asked: { title: string; detail: string; actions: { label: string; run(): void }[] }[] = []
    const options: ChooseOptions = {
        platform: own.host,
        daemon: fake?.link,
        choice: store,
        fallback: 'auto',
        folder: NOTES,
        platformName: 'this computer',
        restart: () => void restarts.count++,
        waiting: (title, detail, actions) => void waited.push(`${title} | ${detail} | ${actions.map((a) => a.label).join(', ')}`),
        functions: fake ? () => fake.functions() : undefined,
        ask: (title, detail, actions) => void asked.push({ title, detail, actions }),
        ...over,
    }
    return { options, own, store, restarts, waited, asked }
}

const labels = (actions: { label: string }[]) => actions.map((a) => a.label)

describe('Choosing the one host', () => {
    it('no daemon: the platform’s host for everything, nothing asked', async () => {
        const fake = daemon({ probe: { there: false, why: 'no socket' } })
        const { options, own } = setup('auto', fake)
        const chosen = await chooseHost(options)
        expect(chosen).toMatchObject({ on: 'platform', why: 'no-daemon', detail: '' })
        expect(chosen.host!.label).toBe('This computer')
        expect(fake.connects).toBe(0)
        expect(fake.asked).toEqual([])
        expect(own.made.count).toBe(1)
    })

    it('a daemon that serves the notes’ folder: everything comes from it, the files’ grant over that folder', async () => {
        const fake = daemon()
        const { options, own, store, waited } = setup('auto', fake)
        const chosen = await chooseHost(options)
        expect(chosen).toMatchObject({ on: 'icanhaz', why: 'chosen' })
        // A glance at the root (once), then the folder itself: not `/`.
        expect(fake.asked).toEqual(['look', 'files'])
        expect(chosen.host!.detail).toContain(`Notes in ${NOTES}`)
        expect(await chosen.host!.fs.readFile('/hello.md')).toBe('on the daemon\n')
        expect(chosen.host!.terminal).toBeDefined()
        expect(chosen.host!.inference).toBeDefined()
        // The platform's host was never made: nothing of it is used.
        expect(own.made.count).toBe(0)
        expect(store.last()).toBe('icanhaz')
        expect(store.root()).toBe('/home/ada/Documents')
        // It answered at once: the window only ever said it was looking,
        // with the way out; never that a tray was asking.
        expect(waited).toEqual(['Looking for icanhaz on this computer | It was found: asking it for these notes. | Use this computer directly'])
    })

    it('says the tray may be asking only once the daemon has kept it waiting', async () => {
        const fake = daemon()
        const connect = fake.link.connect.bind(fake.link)
        // A person at the tray takes their time.
        fake.link.connect = async () => (await new Promise((resolve) => setTimeout(resolve, 60)), connect())
        const { options, waited } = setup('auto', fake, { askingAfterMs: 10 })
        await chooseHost(options)
        expect(waited).toHaveLength(2)
        expect(waited[0]).toContain('Looking for icanhaz on this computer')
        expect(waited[1]).toBe('Waiting for icanhaz on this computer | It has not answered yet: if its tray is asking about notes-app, answer it there. Its key is ab12-cd34. | Use this computer directly')
    })

    it('a link that places the notes itself is asked for them whole: the page names no folder, no words, no look', async () => {
        // (HF7: eznote's Rust side.) The folder is that side's to know;
        // the chooser passes only whether a person chose the daemon's own
        // tree, and whether to look anew at the daemon's root.
        const fake = daemon()
        const placed: { tree: boolean; fresh: boolean }[] = []
        fake.link.files = async ({ tree, fresh, served }) => {
            placed.push({ tree, fresh })
            served?.('/home/ada/Documents')
            return { token: 'files:placed', root: tree ? '/home/ada/Documents' : NOTES }
        }
        fake.link.within = async () => {
            throw new Error('the page is not asked where the folder is')
        }
        const { options, store } = setup('auto', fake)
        const chosen = await chooseHost(options)
        expect(chosen).toMatchObject({ on: 'icanhaz', why: 'chosen' })
        expect(chosen.host!.detail).toContain(`Notes in ${NOTES} there`)
        expect(placed).toEqual([{ tree: false, fresh: true }])
        expect(fake.asked).toEqual([])
        // The daemon's root is kept for the page's words only; a later
        // start does not ask for a new look.
        expect(store.root()).toBe('/home/ada/Documents')
        await chooseHost(options)
        expect(placed[1]).toEqual({ tree: false, fresh: false })
        // A person who chose the daemon's own files: its tree, said so.
        store.set('icanhaz')
        await chooseHost(options)
        expect(placed[2]).toEqual({ tree: true, fresh: false })
        expect(fake.asked).toEqual([])
    })

    it('what such a link lacks is said with the root it serves, and what it remembered wrongly is forgotten', async () => {
        const fake = daemon()
        let lacking: string | null = '/tmp/icanhaz-demo-root'
        fake.link.files = async ({ served }) => {
            served?.(lacking)
            throw new HostError('lacking', 'icanhaz on this computer serves another folder')
        }
        const { options, store } = setup('auto', fake)
        expect(await chooseHost(options)).toMatchObject({ on: 'platform', why: 'lacking' })
        expect(store.root()).toBe('/tmp/icanhaz-demo-root')
        lacking = null
        await chooseHost(options)
        expect(store.root()).toBeNull()
    })

    it('the root is asked for once: a later start looks nowhere', async () => {
        const fake = daemon()
        const { options, store } = setup('auto', fake)
        store.setRoot('/home/ada/Documents')
        await chooseHost(options)
        expect(fake.asked).toEqual(['files'])
    })

    it('a daemon rooted elsewhere lacks the files: passed over, with why and what would change it', async () => {
        const fake = daemon({ root: '/tmp/icanhaz-demo-root' })
        const { options, own } = setup('auto', fake)
        const chosen = await chooseHost(options)
        expect(chosen).toMatchObject({ on: 'platform', why: 'lacking' })
        expect(chosen.detail).toBe(`icanhaz on this computer serves /tmp/icanhaz-demo-root, not your notes in ${NOTES}: start it with its root at or above that folder`)
        expect(chosen.host!.state!()).toEqual({ status: 'ready', detail: chosen.detail })
        // Only the glance was asked: never the files of the demo tree.
        expect(fake.asked).toEqual(['look'])
        expect(own.made.count).toBe(1)
        expect(labels(chosen.host!.actions!())).toContain('Look for icanhaz again')
    })

    it('a daemon remembered as rooted elsewhere is asked again: started above the notes, it is found with nothing pressed', async () => {
        // (Final pass 1.) The first start meets a daemon rooted elsewhere
        // and passes it over; its person starts it again with its root
        // above the notes; the next start must not answer from memory.
        const fake = daemon({ root: '/tmp/icanhaz-demo-root' })
        const { options, store, own } = setup('auto', fake)
        expect(await chooseHost(options)).toMatchObject({ on: 'platform', why: 'lacking' })
        expect(store.root()).toBe('/tmp/icanhaz-demo-root')

        fake.root = '/home/ada/Documents'
        fake.asked.length = 0
        const chosen = await chooseHost(options)
        expect(chosen).toMatchObject({ on: 'icanhaz', why: 'chosen' })
        expect(fake.asked).toEqual(['look', 'files'])
        expect(store.root()).toBe('/home/ada/Documents')
        expect(own.made.count).toBe(1)
        // And a daemon still rooted elsewhere is asked again each start,
        // and still passed over.
        fake.root = '/tmp/icanhaz-demo-root'
        store.setRoot('/tmp/icanhaz-demo-root')
        fake.asked.length = 0
        expect(await chooseHost(options)).toMatchObject({ on: 'platform', why: 'lacking' })
        expect(fake.asked).toEqual(['look'])
    })

    it('a root that moved since it was remembered is found before a note is read', async () => {
        const fake = daemon({ root: '/srv/elsewhere' })
        const { options, store } = setup('auto', fake)
        store.setRoot('/home/ada/Documents')
        const chosen = await chooseHost(options)
        expect(chosen).toMatchObject({ on: 'platform', why: 'lacking' })
        expect(store.root()).toBeNull()
    })

    it('refused: no host, the platform’s is not used until a person chooses it', async () => {
        const fake = daemon()
        fake.answer.files = () => {
            throw new HostError('refused', 'icanhaz refused the files for notes-app: it was declined at the tray')
        }
        const { options, own, store, restarts } = setup('auto', fake)
        const chosen = await chooseHost(options)
        expect(chosen).toMatchObject({ host: null, on: null, why: 'refused' })
        expect(chosen.detail).toContain('declined at the tray')
        expect(own.made.count).toBe(0)
        expect(labels(chosen.actions)).toEqual(['Ask again', 'Use this computer directly'])

        // The refusal outlives the start: with the daemon gone, the next
        // start shows it again instead of landing on the platform's host.
        const gone = daemon({ probe: { there: false, why: 'no socket' } })
        const next = await chooseHost({ ...options, daemon: gone.link })
        expect(next).toMatchObject({ host: null, why: 'refused' })
        expect(next.detail).toContain('(last time)')
        expect(gone.probes).toBe(0)
        expect(own.made.count).toBe(0)

        // "Ask again" forgets it and starts again; nothing was asked meanwhile.
        next.actions[0]!.run()
        expect(store.refused()).toBeNull()
        expect(restarts.count).toBe(1)
        // "Use this computer directly" is the explicit act that moves on.
        next.actions[1]!.run()
        expect(store.get()).toBe('platform')
        const after = await chooseHost(options)
        expect(after).toMatchObject({ on: 'platform', why: 'chosen' })
    })

    it('a machine that never had icanhaz has nothing new in its menu', async () => {
        const fake = daemon({ probe: { there: false, why: 'no socket' } })
        const { options } = setup('auto', fake)
        const chosen = await chooseHost(options)
        expect(chosen.on).toBe('platform')
        expect(chosen.host!.actions!()).toEqual([])
    })

    it('the daemon’s own files are shown only after a question that names its root', async () => {
        const fake = daemon({ root: '/tmp/icanhaz-demo-root' })
        const { options, store, restarts, asked } = setup('auto', fake)
        const chosen = await chooseHost(options)
        // Found and passed over: the way to its own tree is offered.
        expect(labels(chosen.host!.actions!())).toEqual(['Look for icanhaz again', 'Show icanhaz’s own files instead…'])
        chosen.host!.actions!()[1]!.run()
        // One press chooses nothing: it asks, saying whose files and where.
        expect(store.get()).toBe('auto')
        expect(restarts.count).toBe(0)
        expect(asked).toHaveLength(1)
        expect(asked[0]!.detail).toContain('/tmp/icanhaz-demo-root')
        expect(asked[0]!.detail).toContain(`not your notes in ${NOTES}`)
        expect(labels(asked[0]!.actions)).toEqual(['Show them', 'Stay'])
        // "Stay" leaves everything as it was.
        asked[0]!.actions[1]!.run()
        expect(store.get()).toBe('auto')
        expect(restarts.count).toBe(0)
        // "Show them" is the choice.
        asked[0]!.actions[0]!.run()
        expect(store.get()).toBe('icanhaz')
        expect(restarts.count).toBe(1)
    })

    it('a shell with no folder (a page) asks the same way before it connects', async () => {
        const fake = daemon()
        const { options, store, asked } = setup(null, fake, { folder: undefined, fallback: 'platform' })
        const chosen = await chooseHost(options)
        expect(fake.probes).toBe(0)
        expect(labels(chosen.host!.actions!())).toEqual(['Show icanhaz’s own files instead…'])
        chosen.host!.actions!()[0]!.run()
        expect(store.get()).toBeNull()
        expect(asked).toHaveLength(1)
        asked[0]!.actions[0]!.run()
        expect(store.get()).toBe('icanhaz')
    })

    it('a question nobody answered is said as that, and is not remembered as a refusal', async () => {
        const fake = daemon()
        fake.answer.files = () => {
            throw new HostError('refused', 'nobody answered at the tray: icanhaz asked about the files for notes-app and waited 110 s', { unanswered: true })
        }
        const { options, own, store } = setup('auto', fake)
        const chosen = await chooseHost(options)
        // No host (nobody said yes), the platform's not used behind it…
        expect(chosen).toMatchObject({ host: null, why: 'refused' })
        expect(chosen.detail).toContain('nobody answered at the tray')
        expect(chosen.detail).not.toContain('declined')
        expect(own.made.count).toBe(0)
        // …and the next start asks again, since nobody said no.
        expect(store.refused()).toBeNull()
    })

    it('the choice `platform` never probes', async () => {
        const fake = daemon()
        const { options } = setup('platform', fake)
        const chosen = await chooseHost(options)
        expect(chosen).toMatchObject({ on: 'platform', why: 'chosen' })
        expect(fake.probes).toBe(0)
    })

    it('the choice `icanhaz`: the daemon’s own tree, or nothing', async () => {
        const fake = daemon({ root: '/srv/notes' })
        const { options, own } = setup('icanhaz', fake)
        const chosen = await chooseHost(options)
        expect(chosen).toMatchObject({ on: 'icanhaz', why: 'chosen' })
        // No glance: the whole tree was asked for, as chosen.
        expect(fake.asked).toEqual(['files'])
        expect(chosen.host!.detail).toContain('Notes in /srv/notes there')

        const gone = daemon({ probe: { there: false, why: 'no socket' } })
        const none = await chooseHost({ ...options, daemon: gone.link })
        expect(none).toMatchObject({ host: null, why: 'unavailable' })
        expect(none.detail).toBe('icanhaz on this computer is not answering: no socket')
        expect(labels(none.actions)).toEqual(['Try again', 'Use this computer directly'])
        expect(own.made.count).toBe(0)
    })

    it('the choice `icanhaz` is the daemon or nothing: one that lacks the files is not the platform', async () => {
        const fake = daemon()
        fake.answer.files = () => {
            throw new HostError('lacking', 'this icanhaz has nothing that gives the files')
        }
        const { options, own } = setup('icanhaz', fake)
        const chosen = await chooseHost(options)
        expect(chosen).toMatchObject({ host: null, on: null, why: 'lacking' })
        expect(labels(chosen.actions)).toEqual(['Try again', 'Use this computer directly'])
        expect(own.made.count).toBe(0)
    })

    it('`auto`: a daemon that answers the probe and then fails unexplained is no host, not the platform', async () => {
        const fake = daemon()
        fake.link.connect = async () => {
            throw new Error('something nobody named')
        }
        const { options, own } = setup('auto', fake)
        const chosen = await chooseHost(options)
        expect(chosen).toMatchObject({ host: null, on: null, why: 'unavailable' })
        expect(labels(chosen.actions)).toEqual(['Try again', 'Use this computer directly'])
        expect(own.made.count).toBe(0)
    })

    it('the choice `icanhaz`: a daemon that answers the probe and then goes is not the platform either', async () => {
        const fake = daemon()
        fake.link.connect = async () => {
            throw new HostError('away', 'icanhaz stopped answering at this start')
        }
        const { options, own } = setup('icanhaz', fake)
        const chosen = await chooseHost(options)
        expect(chosen).toMatchObject({ host: null, on: null, why: 'unavailable' })
        expect(own.made.count).toBe(0)
    })

    it('terminals turned off: the host has none, and none is ever asked for', async () => {
        const fake = daemon()
        const { options } = setup('icanhaz', fake, { daemonOptions: { terminals: false } })
        const host = (await chooseHost(options)).host!
        expect(host.terminal).toBeUndefined()
        expect(host.detail).not.toContain('terminal')
        expect(fake.asked).toEqual(['files'])
        // Nothing to say in the block unless the shell gives the words.
        expect(host.noTerminal).toBeUndefined()
    })

    it('terminals turned off: the host carries the shell’s words for a terminal block, and none when they are on', async () => {
        // (The final pass's item 9: the block said "install icanhaz" on a
        // page that was on icanhaz.)
        const words = 'Terminals are off for this page: turn them on in the menu.'
        const off = setup('icanhaz', daemon(), { daemonOptions: { terminals: false, noTerminals: words } })
        expect((await chooseHost(off.options)).host!.noTerminal).toBe(words)
        const on = setup('icanhaz', daemon(), { daemonOptions: { terminals: true, noTerminals: words } })
        const host = (await chooseHost(on.options)).host!
        expect(host.terminal).toBeDefined()
        expect(host.noTerminal).toBeUndefined()
    })

    it('`auto` without a folder never chooses the daemon (a page’s daemon is by explicit choice)', async () => {
        const fake = daemon()
        const { options } = setup('auto', fake, { folder: undefined })
        const chosen = await chooseHost(options)
        expect(chosen.on).toBe('platform')
        expect(fake.probes).toBe(0)
    })

    it('says so when a start lands on the platform after one on the daemon', async () => {
        const fake = daemon()
        const { options } = setup('auto', fake)
        await chooseHost(options)
        const gone = daemon({ probe: { there: false, why: 'no socket' } })
        const chosen = await chooseHost({ ...options, daemon: gone.link })
        expect(chosen).toMatchObject({ on: 'platform', why: 'no-daemon', detail: 'icanhaz was not found at this start; this window is on this computer directly' })
        // And the way to look again is there, since there was one.
        expect(labels(chosen.host!.actions!())).toEqual(['Look for icanhaz again'])
    })

    it('something that answers and must not be trusted is said, not used', async () => {
        const fake = daemon({ probe: { there: false, untrusted: true, why: 'the socket is served by uid 1001' } })
        const { options } = setup('auto', fake)
        const chosen = await chooseHost(options)
        expect(chosen).toMatchObject({ on: 'platform', why: 'no-daemon', detail: 'icanhaz was found and not used: the socket is served by uid 1001' })
        expect(fake.connects).toBe(0)
    })

    it('a window pinned to the platform is the platform’s, whatever the choice', async () => {
        const fake = daemon()
        const { options } = setup('icanhaz', fake, { pinned: 'The folder was named on the command line' })
        const chosen = await chooseHost(options)
        expect(chosen).toMatchObject({ on: 'platform', why: 'pinned' })
        expect(fake.probes).toBe(0)
        expect(chosen.host!.actions!()).toEqual([])
    })
})

describe('A daemon as the host, mid-session', () => {
    const onDaemon = async (fake: Fake) => (await chooseHost(setup('auto', fake).options)).host!

    it('asks for a terminal and for the model the first time each is used, not at start', async () => {
        const fake = daemon()
        const host = await onDaemon(fake)
        expect(fake.asked).toEqual(['look', 'files'])
        await host.terminal!.open({ cols: 80, rows: 24 })
        await host.terminal!.open({ cols: 80, rows: 24 })
        expect(fake.asked).toEqual(['look', 'files', 'terminal'])
        for await (const event of host.inference!.complete({ messages: [] })) expect(event).toEqual({ type: 'text', text: 'from the daemon' })
        expect(fake.asked).toEqual(['look', 'files', 'terminal', 'model'])
    })

    it('a model whose provider failed is the model’s failure: no refusal, no new question', async () => {
        const fake = daemon()
        const { options, store } = setup('auto', fake)
        let fail = true
        const functions = fake.functions
        fake.functions = () => ({
            ...functions(),
            model: (grant) => ({
                async *complete() {
                    await grant()
                    if (fail) throw new Failed('the provider is overloaded')
                    yield { type: 'text' as const, text: 'an answer' }
                },
            }),
        })
        const host = (await chooseHost(options)).host!
        const ask = async () => {
            let out = ''
            for await (const event of host.inference!.complete({ messages: [] })) if (event.type === 'text') out += event.text
            return out
        }
        await expect(ask()).rejects.toThrow('The model failed: the provider is overloaded')
        await expect(ask()).rejects.not.toMatchObject({ outcome: 'refused' })
        fail = false
        expect(await ask()).toBe('an answer')
        // The grant was asked for once; nothing was remembered as a refusal.
        expect(fake.asked.filter((kind) => kind === 'model')).toHaveLength(1)
        expect(store.refused()).toBeNull()
    })

    it('a refused terminal stops and says so; the next block asks again', async () => {
        const fake = daemon()
        const host = await onDaemon(fake)
        fake.answer.terminal = () => {
            throw new HostError('refused', 'icanhaz refused a terminal for notes-app: it was declined at the tray')
        }
        await expect(host.terminal!.open({ cols: 80, rows: 24 })).rejects.toThrow(/declined at the tray/)
        // Not cached: the next explicit act is a new request.
        fake.answer.terminal = undefined
        await host.terminal!.open({ cols: 80, rows: 24 })
        expect(fake.asked.filter((kind) => kind === 'terminal')).toHaveLength(2)
        // The host itself is fine: a terminal is optional.
        expect(host.state!().status).toBe('ready')
    })

    it('files revoked mid-session: the next read is refused and said, and nothing else steps in', async () => {
        const fake = daemon()
        const host = await onDaemon(fake)
        const heard: string[] = []
        host.subscribe!(() => heard.push(host.state!().status))
        expect(await host.fs.readFile('/hello.md')).toBe('on the daemon\n')
        // The tray revokes the files: calls fail, and the daemon, asked,
        // says the grant is no good.
        fake.broken = new Error('read /hello.md: access')
        fake.alive = () => false
        await expect(host.fs.readFile('/hello.md')).rejects.toMatchObject({ outcome: 'refused' })
        expect(host.state!()).toMatchObject({ status: 'refused' })
        expect(host.state!().detail).toContain('no longer good')
        expect(heard).toEqual(['refused'])
    })

    it('a revocation mid-session is remembered: the next start shows it, daemon or no daemon', async () => {
        const fake = daemon()
        const first = setup('auto', fake)
        const host = (await chooseHost(first.options)).host!
        // The files are revoked at the tray while the window is open.
        fake.broken = new Error('read /hello.md: access')
        fake.alive = () => false
        await expect(host.fs.readFile('/hello.md')).rejects.toMatchObject({ outcome: 'refused' })
        expect(first.store.refused()).toContain('no longer good')

        // The tray is quit, eznote started again: not this computer's own
        // files and shell as if nobody had said no.
        const gone = daemon({ probe: { there: false, why: 'no socket' } })
        const next = await chooseHost({ ...first.options, daemon: gone.link })
        expect(next).toMatchObject({ host: null, why: 'refused' })
        expect(first.own.made.count).toBe(0)
        expect(labels(next.actions)).toEqual(['Ask again', 'Use this computer directly'])
    })

    it('a terminal revoked mid-session is remembered too; one declined when first asked is not', async () => {
        const fake = daemon()
        const { options, store } = setup('auto', fake)
        const host = (await chooseHost(options)).host!
        // Declined at its first asking: the block says so, nothing more.
        fake.answer.terminal = () => {
            throw new HostError('refused', 'icanhaz refused a terminal for notes-app: it was declined at the tray')
        }
        await expect(host.terminal!.open({ cols: 80, rows: 24 })).rejects.toMatchObject({ outcome: 'refused' })
        expect(store.refused()).toBeNull()
        // Granted, then revoked at the tray: the daemon refuses the grant
        // it gave. That is a no to remember.
        fake.answer.terminal = undefined
        const functions = fake.functions
        fake.functions = () => ({
            ...functions(),
            shell: async () => {
                throw new Refused('terminal refused: revoked', 'revoked')
            },
        })
        const fresh = setup('auto', fake)
        const revoked = (await chooseHost(fresh.options)).host!
        await expect(revoked.terminal!.open({ cols: 80, rows: 24 })).rejects.toMatchObject({ outcome: 'refused' })
        expect(fresh.store.refused()).toContain('refused a terminal')
    })

    it('the daemon gone mid-session: away, and it stays away (no mending behind the editor)', async () => {
        const fake = daemon()
        const host = await onDaemon(fake)
        fake.broken = new Error('WebSocket closed')
        fake.alive = () => {
            throw new Error('WebSocket closed')
        }
        await expect(host.fs.readFile('/hello.md')).rejects.toMatchObject({ outcome: 'away' })
        expect(host.state!().status).toBe('away')
        // What went wrong first is what stays said: a later call that
        // fails another way (the daemon back, the old grant unknown to
        // it) is that failure's echo.
        const first = host.state!().detail
        await new Promise((resolve) => setTimeout(resolve, 5))
        fake.alive = () => false
        await expect(host.fs.readFile('/hello.md')).rejects.toThrow()
        expect(host.state!()).toEqual({ status: 'away', detail: first })
        // The daemon is back: the state does not flip by itself, and the
        // way on is a person's.
        fake.broken = null
        fake.alive = () => true
        expect(host.state!().status).toBe('away')
        expect(labels(host.actions!())).toEqual(['Choose the host again', 'Use this computer directly'])
    })

    it('the daemon started again under the window: the grant lives, what was open is gone, and that is away', async () => {
        const fake = daemon()
        const host = await onDaemon(fake)
        // The new daemon knows the grant (an application's outlives a
        // restart) and would open the files afresh; the root this window
        // mounted died with the old connection, so every call on it fails.
        fake.broken = new Error('the daemon closed the call without a reply')
        fake.alive = () => true
        fake.mounted = () => false
        await expect(host.fs.readFile('/hello.md')).rejects.toMatchObject({ outcome: 'away' })
        expect(host.state!().status).toBe('away')
        expect(host.state!().detail).toContain('was started again')
    })

    it('a save is whole or not at all: written beside the note, then put in its place', async () => {
        const fake = daemon()
        const calls: string[] = []
        const functions = fake.functions
        fake.functions = () => ({
            ...functions(),
            async mount() {
                const files = memoryVfs({ '/sub/note.md': 'old text, longer than the new\n' })
                return {
                    ...files,
                    writeFile: async (path: string, data: string) => (calls.push(`write ${path}`), files.writeFile(path, data)),
                    rename: async (from: string, to: string) => (calls.push(`rename ${from} -> ${to}`), files.rename(from, to)),
                }
            },
        })
        const host = (await chooseHost(setup('auto', fake).options)).host!
        await host.fs.writeFile('/sub/note.md', 'new\n')
        expect(await host.fs.readFile('/sub/note.md')).toBe('new\n')
        // Never onto the note itself (a daemon that died mid-write would
        // leave new text with the old tail): a hidden file beside it,
        // renamed over it.
        expect(calls).toHaveLength(2)
        expect(calls[0]).toMatch(/^write \/sub\/\.note\.md\.[0-9a-z]+\.tmp$/)
        expect(calls[1]).toBe(`rename ${calls[0]!.slice('write '.length)} -> /sub/note.md`)
        expect((await host.fs.readDir('/sub')).map((entry) => (typeof entry === 'string' ? entry : entry[0]))).toEqual(['note.md'])
    })

    it('a file that is simply not there is the file’s own error, not the host’s', async () => {
        const fake = daemon()
        const host = await onDaemon(fake)
        await expect(host.fs.readFile('/missing.md')).rejects.toThrow()
        expect(host.state!().status).toBe('ready')
    })
})
