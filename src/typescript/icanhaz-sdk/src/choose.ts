// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The single place that decides which host an editor is on
 * (docs/agent-2026-11-13/sdk.md, "How the host is chosen").
 *
 * Once, at start: one host, or none. Never parts of two. The result says
 * which and why as data, so the shell can show it and a test can read it.
 *
 * The order of the cases below is the design:
 *
 * 1. a window pinned to the platform (a folder named on the command
 *    line) is on the platform's host, whatever else;
 * 2. the choice `platform` never probes;
 * 3. a refusal remembered from last time is shown again, not routed
 *    around: only "Ask again" or "Use this … directly" moves on;
 * 4. no daemon: the platform's host under `auto` (said, when the last
 *    start was on the daemon), no host under `icanhaz`;
 * 5. a daemon that lacks the files (it does not serve the notes' folder)
 *    is passed over under `auto`, with why;
 * 6. a daemon that refuses leaves **no host**, and is remembered.
 *
 * Under `auto` the notes are the same folder on either host (`folder`),
 * so a start that lands on the other host moves nobody's notes. The
 * daemon's own tree is shown only under `icanhaz`, a person's choice.
 */
import type { EditorHost, HostAction } from '@joinezco/markdown-editor'
import { daemonHost, overTransport, type DaemonFunctions, type DaemonHostOptions } from './daemon-host'
import { asHostError, HostError, type DaemonLink } from './link'
import { askOver } from './screen'
import type { ChoiceStore, HostChoice } from './choice'

export interface ChooseOptions {
    /** The platform's own host, made only if it is the one chosen. */
    platform: () => EditorHost | Promise<EditorHost>
    /** How a daemon is reached; without it only the platform's is. */
    daemon?: DaemonLink
    /** The person's choice and what was learned, kept by the shell. */
    choice: ChoiceStore
    /** The choice when the person has made none: `auto` for a program of
     *  the user's own, `platform` for a page (which should not open a
     *  socket to its visitor's machine unasked). */
    fallback?: HostChoice
    /** The notes' folder on this machine, for `auto`: the daemon is
     *  chosen only if it serves this folder. Without it `auto` never
     *  chooses the daemon (a page has no folder: its daemon is by
     *  explicit choice). */
    folder?: string
    /** This window is the platform's whatever the choice, and why ("the
     *  folder was named on the command line"). */
    pinned?: string
    /** What to call the platform's host in the actions' words: "this
     *  computer", "this browser". */
    platformName: string
    /** Start again with the choice as it now is (reload the window). */
    restart: () => void
    /** Shown while the daemon's person is deciding: what is waited for,
     *  what to check there, and the way out, from its first frame. */
    waiting?: (title: string, detail: string, actions: HostAction[]) => void
    /** How long the daemon may keep the start waiting before the window
     *  says its tray may be asking (1.5 s; a test's is shorter). */
    askingAfterMs?: number
    /** Ask a question over the window, with its answers as buttons (the
     *  SDK's own overlay unless given; a test gives a recorder). */
    ask?: (title: string, detail: string, actions: HostAction[]) => void
    /** Passed to the daemon's host. */
    daemonOptions?: Omit<DaemonHostOptions, 'actions' | 'folder' | 'rootMemory' | 'refused'>
    /** The daemon's functions over a transport; the real ones unless a
     *  test gives others. */
    functions?: (transport: Awaited<ReturnType<DaemonLink['connect']>>) => DaemonFunctions
}

export type Why =
    /** The choice named it, or `auto` found the daemon serving the notes. */
    | 'chosen'
    /** `auto`, and no daemon answered. */
    | 'no-daemon'
    /** The daemon (or its person) said no: no host. */
    | 'refused'
    /** The daemon cannot give the files: passed over, or no host. */
    | 'lacking'
    /** The choice is the daemon and it does not answer: no host. */
    | 'unavailable'
    /** The window is the platform's by its own launch. */
    | 'pinned'

export interface Chosen {
    /** The one host, or null: the editor has none and says why. */
    host: EditorHost | null
    on: 'icanhaz' | 'platform' | null
    why: Why
    /** A sentence for a person. */
    detail: string
    /** What a person can do now; for the screen shown when there is no
     *  host (a host carries its own on its line). */
    actions: HostAction[]
    /** How long the probe took, in ms (0 when none ran). */
    probeMs: number
}

export async function chooseHost(options: ChooseOptions): Promise<Chosen> {
    const { choice, daemon, platformName, restart } = options
    const chosen: HostChoice = choice.get() ?? options.fallback ?? 'auto'
    /** The start before this one was on the daemon (read now: this start's landing is recorded over it). */
    const lastOnDaemon = choice.last() === 'icanhaz'

    // ==========================================================================
    // What a person can do about the choice
    // ==========================================================================

    const set = (next: HostChoice, also?: () => void) => () => {
        choice.set(next)
        choice.setRefused(null)
        also?.()
        restart()
    }
    const usePlatform: HostAction = { label: `Use ${platformName} directly`, run: set('platform') }
    // "Automatic" where the notes can be the same folder on either host;
    // else the daemon's own files, said as that.
    const useAuto: HostAction | null = daemon && options.folder !== undefined ? { label: 'Use icanhaz when it serves these notes', run: set('auto', () => choice.setRoot(null)) } : null
    // The daemon's own files in place of these notes is never one press:
    // the row asks first, naming the daemon's root when it is known (fix1:
    // "showing its root before it is chosen"). "Show them" is the choice.
    const ask = options.ask ?? askOver
    const useDaemonTree = (): HostAction | null =>
        daemon
            ? {
                  label: 'Show icanhaz’s own files instead…',
                  run() {
                      const root = choice.root()
                      const whose = root ? `${daemon.label} serves ${root}` : `${daemon.label} will be asked for its files`
                      const instead = options.folder !== undefined ? `, not your notes in ${options.folder}` : `, not the notes ${platformName} keeps`
                      ask(`Show the files of ${daemon.label} in this window?`, `${whose}. This window will show those files${instead}; its terminals and its model will be that daemon’s too.`, [
                          { label: 'Show them', run: set('icanhaz') },
                          { label: 'Stay', run: () => {} },
                      ])
                  },
              }
            : null
    const again = (label: string): HostAction => ({
        label,
        run() {
            choice.setRefused(null)
            choice.setRoot(null)
            restart()
        },
    })

    // ==========================================================================
    // The platform's host, with its line's words and the ways elsewhere
    // ==========================================================================

    /** `found`: a daemon answered the probe at this start. */
    const onPlatform = async (why: Why, detail: string, probeMs = 0, found = false): Promise<Chosen> => {
        const own = await options.platform()
        const actions = (): HostAction[] => {
            const rows = [...(own.actions?.() ?? [])]
            if (why === 'pinned' || !daemon) return rows
            if (chosen === 'auto') {
                // Rows about icanhaz only where there is one to speak of:
                // found at this start (and passed over), or the host of
                // the start before. A machine that never had icanhaz has
                // the menu it always had.
                if (found || lastOnDaemon) rows.push(again('Look for icanhaz again'))
                const tree = found ? useDaemonTree() : null
                if (tree) rows.push(tree)
            } else if (useAuto) {
                // The choice is the platform's: the way back to looking.
                rows.push(useAuto)
            } else {
                // A shell with no folder of its own (a page): the daemon's
                // files are all a daemon can be to it, asked about first.
                const tree = useDaemonTree()
                if (tree) rows.push(tree)
            }
            return rows
        }
        // How the window came to be here, when that needs saying, is the
        // host's word (under its line, on its row); the host is fine.
        const host: EditorHost = { ...own, actions, ...(detail && !own.state ? { state: () => ({ status: 'ready' as const, detail }) } : {}) }
        choice.setLast('platform')
        return { host, on: 'platform', why, detail, actions: [], probeMs }
    }
    const none = (why: Why, detail: string, actions: HostAction[], probeMs = 0): Chosen => ({ host: null, on: null, why, detail, actions, probeMs })

    // ==========================================================================
    // The decision
    // ==========================================================================

    if (options.pinned) return onPlatform('pinned', options.pinned)
    if (chosen === 'platform' || !daemon) return onPlatform('chosen', '')
    // `auto` is "the same notes through the daemon": without a folder to
    // hold it to, there is nothing `auto` may choose but the platform.
    if (chosen === 'auto' && options.folder === undefined) return onPlatform('chosen', '')

    // A refusal is an answer. Starting again (with the tray closed, say)
    // must not land on the platform's host as if nobody had said no.
    const refusedBefore = choice.refused()
    if (refusedBefore) return none('refused', `${refusedBefore} (last time)`, [again('Ask again'), usePlatform])

    const started = performance.now()
    const probe = await daemon.probe().catch((error): { there: false; why: string; untrusted?: boolean } => ({ there: false, why: String(error) }))
    const probeMs = performance.now() - started
    if (!probe.there) {
        if (chosen === 'icanhaz') return none('unavailable', `${daemon.label} is not answering: ${probe.why}`, [again('Try again'), usePlatform], probeMs)
        // Something that answers and must not be trusted is said, not
        // used. And a start that lands here after one on the daemon says
        // so: the notes are the same folder, the host is not.
        const detail = probe.untrusted
            ? `icanhaz was found and not used: ${probe.why}`
            : lastOnDaemon
              ? `icanhaz was not found at this start; this window is on ${platformName} directly`
              : ''
        return onPlatform('no-daemon', detail, probeMs)
    }

    let asking: ReturnType<typeof setTimeout> | undefined
    try {
        // The way out stands beside the wait from its first frame: a
        // person who is not at the tray is never held. The words are true
        // at each moment: the window is looking, until the daemon has kept
        // it waiting long enough that a person is likely being asked (a
        // session that is known proves itself in moments; registering, or
        // a grant not yet held, waits on the tray).
        options.waiting?.(`Looking for ${daemon.label}`, 'It was found: asking it for these notes.', [usePlatform])
        const proof = await daemon.proof?.().catch(() => undefined)
        asking = setTimeout(
            () => options.waiting?.(`Waiting for ${daemon.label}`, `It has not answered yet: if its tray is asking about ${daemon.asker}, answer it there${proof ? `. ${proof}` : ''}.`, [usePlatform]),
            options.askingAfterMs ?? 1500,
        )
        const transport = await daemon.connect()
        const functions = (options.functions ?? overTransport)(transport)
        const host = await daemonHost(daemon, functions, {
            ...options.daemonOptions,
            // `auto`: the notes' own folder, or not this host. `icanhaz`:
            // the daemon's tree, as the person chose.
            folder: chosen === 'auto' ? options.folder : undefined,
            rootMemory: { get: () => choice.root(), set: (root) => choice.setRoot(root) },
            // A revocation while the window is open is a refusal like one
            // at start: the next start shows it, whether or not the
            // daemon is up, and never another host without a press.
            refused: (detail) => choice.setRefused(detail),
            actions: () => [again('Choose the host again'), usePlatform, ...(chosen === 'icanhaz' && useAuto ? [useAuto] : [])],
        })
        clearTimeout(asking)
        choice.setLast('icanhaz')
        return { host, on: 'icanhaz', why: 'chosen', detail: host.detail ?? '', actions: [], probeMs }
    } catch (error) {
        clearTimeout(asking)
        const failure = error instanceof HostError ? error : asHostError(error, 'the files', daemon.asker)
        if (failure.outcome === 'refused') {
            // A question nobody answered is not an answer: shown, with
            // the same two ways on, and asked again at the next start.
            if (!failure.unanswered) choice.setRefused(failure.message)
            return none('refused', failure.message, [again('Ask again'), usePlatform], probeMs)
        }
        if (failure.outcome === 'lacking') {
            // A property of the host, found before anything was used: it
            // is not chosen. `auto` goes on to the platform's host and
            // says why; a person who asked for the daemon gets no host.
            if (chosen === 'auto') return onPlatform('lacking', failure.message, probeMs, true)
            return none('lacking', failure.message, [again('Try again'), usePlatform], probeMs)
        }
        // It answered the probe, and then something else happened (it
        // stopped answering, it is not the daemon this shell first met,
        // an error nobody named). That is not "no connection": a daemon
        // is there. No host, said, with the two ways on; only a probe
        // that finds nothing sends `auto` to the platform's host.
        return none('unavailable', failure.message, [again('Try again'), usePlatform], probeMs)
    }
}
