// SPDX-License-Identifier: AGPL-3.0-only
/**
 * How a shell reaches a daemon and asks it for grants
 * (docs/agent-2026-11-13/sdk.md, "How each shell reaches a daemon").
 *
 * Everything above the transport is the same for every shell (the files,
 * the terminals, the model: `@joinezco/icanhaz-web`'s client). What
 * differs is who the shell is to the daemon, and so how it connects and
 * how it asks: a page is its origin on the daemon's WebSocket and asks the
 * broker; a native application proves a key on the daemon's own socket and
 * holds its grants there. A `DaemonLink` is that difference, and nothing
 * else.
 */
import { NoReply, Refused, Unreachable, type Transport } from '@joinezco/icanhaz-web'

/** What a grant is asked for. The words are the SDK's; each link turns
 *  them into the daemon's capability kinds. `look`: a read-only glance at
 *  the daemon's root, to learn where its files are, released at once. */
export type GrantKind = 'files' | 'terminal' | 'model' | 'look'

/**
 * Why a host gave nothing. The three are different outcomes on purpose:
 *
 * - `refused`: it is there and said no (a person at the tray, a grant
 *   revoked, a page the daemon does not know). Never worked around.
 * - `lacking`: it is there and cannot (it does not serve the notes'
 *   folder, no model is configured). A property of the host.
 * - `away`: it does not answer.
 */
export type Outcome = 'refused' | 'lacking' | 'away'

export class HostError extends Error {
    readonly outcome: Outcome
    /** Nobody answered the daemon's question in time. Not a host (nobody
     *  said yes), and not a refusal to remember (nobody said no): the next
     *  start asks again. */
    readonly unanswered: boolean
    constructor(outcome: Outcome, message: string, more: { unanswered?: boolean } = {}) {
        super(message)
        this.name = 'HostError'
        this.outcome = outcome
        this.unanswered = more.unanswered === true
    }
}

/** What a probe found. `untrusted`: something answers that must not be
 *  used (a socket another account serves, a daemon that serves no pages),
 *  with why. */
export type Probe = { there: true } | { there: false; why: string; untrusted?: boolean }

export interface DaemonLink {
    /** The host's name on the editor's line: "icanhaz on this computer". */
    readonly label: string
    /** Who is asking, as the daemon's person sees it ("eznote", the
     *  page's origin): for the refusals' words. */
    readonly asker: string
    /** What to check at the daemon's prompt before approving (an
     *  application's key fingerprint), for the waiting screen. */
    proof?(): Promise<string | undefined>
    /** Is a daemon there? Asks nothing of anyone, and is bounded: it runs
     *  before the first paint. */
    probe(): Promise<Probe>
    /** Become known to the daemon and open the transport. An application
     *  registers here, which may wait on a person. Throws a `HostError`. */
    connect(): Promise<Transport>
    /** A grant of `kind`: the one already held, else asked of the person.
     *  Throws a `HostError`. `path` (files): the directory under the
     *  daemon's root; `readOnly` (files): to read and follow them only. */
    grant(kind: GrantKind, reason: string, options?: { path?: string; readOnly?: boolean }): Promise<string>
    /**
     * The notes' files, by a link whose own trusted side knows which
     * folder the shell was opened on (eznote's Rust side: the page that
     * chooses the host is where a note's script runs, so it names no
     * path and no reason). `tree`: the daemon's whole tree in place of
     * the notes, a person's explicit choice. `fresh`: look anew at where
     * the daemon keeps its files. Given, the link's own side holds the
     * shell to this host. Answers the grant and the directory it is
     * rooted at; `served` hears the daemon's root when it is learned
     * (null: what was remembered is no longer so). Throws a `HostError`
     * (`lacking` when the daemon does not serve the folder).
     *
     * A link with `files` is never asked `grant('files' | 'look')`.
     */
    files?(options: { tree: boolean; fresh: boolean; served?: (root: string | null) => void }): Promise<{ token: string; root: string }>
    /** Which daemon this is, once that is proved (a page's pinned
     *  identity, in the short form a person compares): said on the
     *  host's line. */
    proved?(): string | undefined
    /** Give a grant back (the glance at the root). */
    release?(token: string): Promise<void>
    /** Where `folder`, a directory of this machine, is under `root`, the
     *  daemon's: a relative path (`''` when they are the same directory),
     *  or null when the daemon does not serve it. Only a shell that
     *  shares the daemon's disk can tell; a page has no folders. */
    within?(root: string, folder: string): Promise<string | null>
}

/**
 * One table from what was observed to what it means (sdk.md, "From what
 * is seen to what is said"). Everything the client under this SDK throws
 * comes through here, so "refused" and "not there" are told apart by
 * type, never by reading words:
 *
 * | thrown                         | outcome   |
 * |--------------------------------|-----------|
 * | `HostError`                    | its own   |
 * | `Refused`, reason "no model"   | `lacking` |
 * | `Refused` (the daemon said no) | `refused` |
 * | `Unreachable` (no connection)  | `away`    |
 * | `NoReply` (closed, no answer)  | `away`    |
 * | anything else                  | `away`    |
 */
export function asHostError(error: unknown, what: string, asker: string): HostError {
    if (error instanceof HostError) return error
    const text = error instanceof Error ? error.message : String(error)
    if (error instanceof Refused) {
        if (/no model|no provider/i.test(error.reason)) return new HostError('lacking', `this icanhaz has no model to give (${error.reason})`)
        return new HostError('refused', `icanhaz refused ${what} for ${asker}: ${error.reason}`)
    }
    if (error instanceof Unreachable || error instanceof NoReply) return new HostError('away', `icanhaz is not answering (${text})`)
    return new HostError('away', `icanhaz is not answering (${text})`)
}
