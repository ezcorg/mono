// SPDX-License-Identifier: AGPL-3.0-only
/**
 * A page's link to a daemon on the same machine: the route the daemon has
 * offered a web origin all along (sdk.md, "A page: the route we had").
 *
 * The daemon's WebSocket on loopback accepts a handshake that carries an
 * `Origin`, holds the origin to its host list, and asks its person for
 * each grant. This module loosens nothing there, and is careful with what
 * that route is worth, since the port is loopback TCP and any program of
 * any account on the machine can dial it and claim an origin (sdk.md, "The
 * security statement"):
 *
 * - **No pairing secret is stored or presented.** A remembered approval
 *   is a secret one program on the port could collect and replay. Each
 *   grant is asked of the person and lasts the daemon's short default.
 * - **Loopback addresses only.** A page does not send its notes to an
 *   address a link named.
 * - **No terminal** unless the shell turns it on. It is asked as a
 *   sandboxed one, which icanhaz does not have yet: what it gives, and
 *   says in its prompt, is the login shell.
 * - **The model is asked with a budget**, shown on the consent card.
 * - **The daemon is held to the identity first met** when the shell gives
 *   a place to remember it (`pin`): `pin.ts` says how it is proved, and
 *   what a proof from a page cannot rule out.
 */
import { brokerRequestScoped, connect, type CapabilityKind, type Denied, type Transport } from '@joinezco/icanhaz-web'
import { asHostError, HostError, type DaemonLink, type GrantKind, type Probe } from './link'
import { claimedIdentity, holdToPin, mismatch, shortIdentity, type DaemonPin } from './pin'

export interface PageLinkOptions {
    /** The daemon's WebSocket; loopback only. */
    ws?: string
    /** The host's name; "icanhaz on this computer" by default. */
    label?: string
    /** How long the probe waits for the socket to open, in ms. */
    probeMs?: number
    /** The most tokens the model's grant may spend. */
    tokenBudget?: number
    /** How long a question may wait on the person at the tray, in ms:
     *  under the broker's own two minutes, after which it answers
     *  "rejected" for them. */
    consentMs?: number
    /** Who this is to the daemon, for the refusals' words: the page's
     *  origin unless given (a program that is no page has none). */
    asker?: string
    /** Where the identity of the daemon first met at `ws` is remembered
     *  (beside the shell's remembered choice of it). Given, only a daemon
     *  that proves that identity is used, and the first one met is
     *  remembered once it has proved its own (`pin.ts`). Without it the
     *  page uses whatever answers on the port. */
    pin?: DaemonPin
}

/** The daemon's default WebSocket, where a tray listens. */
export const DEFAULT_WS = 'ws://127.0.0.1:7777'

/** Whether `url` is a WebSocket on this machine: `ws://` to a loopback
 *  literal or `localhost`. Anything else is refused before a byte goes. */
export function isLoopbackWs(url: string): boolean {
    try {
        const parsed = new URL(url)
        return parsed.protocol === 'ws:' && ['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname)
    } catch {
        return false
    }
}

const WHAT: Record<GrantKind, string> = { files: 'the files', terminal: 'a terminal', model: 'a model', look: 'a look at its files' }

/** A broker's denial as a `HostError`, in words that say who refused and
 *  what to do. `not-authorized` on a first request is a page the tray has
 *  not met: it refuses those without a prompt, so the page must say where
 *  the approval is given, and what approving an address means. */
export function denied(kind: GrantKind, denial: Denied, asker: string): HostError {
    const what = WHAT[kind]
    switch (denial.tag) {
        case 'user-rejected':
            return new HostError('refused', `icanhaz refused ${what} for ${asker}: it was declined at the tray`)
        case 'not-authorized':
            return new HostError(
                'refused',
                `icanhaz does not know ${asker} yet. In the tray, under Hosts, approve ${asker}, then ask again. ` +
                    `That approves whatever is served at this address, and any program on this computer that claims it`,
            )
        case 'revoked':
            return new HostError('refused', `icanhaz revoked ${what} for ${asker}: change it under Grants in the tray, then ask again`)
        case 'no-provider':
            return new HostError('lacking', `this icanhaz has nothing that gives ${what}`)
        case 'unsupported':
            return new HostError('lacking', `this icanhaz cannot give ${what}: ${denial.val}`)
        case 'quota':
            return new HostError('refused', `icanhaz refused ${what} for ${asker}: too many grants are held`)
        default:
            return new HostError('refused', `icanhaz refused ${what} for ${asker}: ${denial.val}`)
    }
}

export function pageLink(options: PageLinkOptions = {}): DaemonLink {
    const ws = options.ws ?? DEFAULT_WS
    const origin = options.asker ?? (typeof location !== 'undefined' && location.origin !== 'null' ? location.origin : 'this program')
    const label = options.label ?? 'icanhaz on this computer'
    let transport: Transport | null = null
    /** The connection whose answerer has proved the pinned identity. */
    let proved: Transport | null = null
    let identity: string | undefined
    const where = { label, ws, audience: origin }

    const want = (kind: GrantKind, path: string, readOnly = false): CapabilityKind => {
        // What the editor uses of the files: it reads, writes, makes,
        // deletes and renames, and follows outside changes.
        if (kind === 'files') return { tag: 'filesystem', val: { roots: [{ path, rights: readOnly ? { read: true, watch: true } : { read: true, write: true, create: true, delete: true, watch: true } }] } }
        if (kind === 'look') return { tag: 'filesystem', val: { roots: [{ path: '/', rights: { read: true } }] } }
        // Asked as a sandboxed shell, which icanhaz has none of yet and so
        // refuses: a page has no terminal until it does. Not asked for as
        // the login shell instead: that is more than a page should hold.
        if (kind === 'terminal') return { tag: 'terminal', val: { shell: undefined, jailed: true } }
        return { tag: 'inference', val: { models: [] } }
    }

    return {
        label,
        asker: origin,
        // What a person can check before approving: which daemon this
        // page will accept. (At a first meeting there is none yet: the
        // one that answers is named in the request's refusal, below, and
        // remembered once it has proved itself.)
        async proof() {
            const pinned = options.pin?.get()
            return pinned ? `This page uses only the daemon it first met there, ${shortIdentity(pinned)}` : undefined
        },
        proved: () => (identity ? shortIdentity(identity) : undefined),
        async probe(): Promise<Probe> {
            if (!isLoopbackWs(ws)) return { there: false, untrusted: true, why: `${ws} is not an address on this computer: a page connects to icanhaz on loopback only` }
            // A socket that opens and stays open is a daemon that serves
            // pages; one that errors or stays silent is none; one that
            // opens and closes at once has its `browsers` switch off.
            // Nothing is sent on it.
            return new Promise((resolve) => {
                let socket: WebSocket
                try {
                    socket = new WebSocket(ws)
                } catch (error) {
                    resolve({ there: false, why: `no socket to ${ws} (${error instanceof Error ? error.message : String(error)})` })
                    return
                }
                let settle: ReturnType<typeof setTimeout> | undefined
                const done = (probe: Probe) => {
                    clearTimeout(timer)
                    clearTimeout(settle)
                    socket.onopen = socket.onerror = socket.onclose = null
                    try {
                        socket.close()
                    } catch {
                        /* never opened */
                    }
                    resolve(probe)
                }
                const timer = setTimeout(() => done({ there: false, why: `nothing answered at ${ws} in time` }), options.probeMs ?? 1500)
                socket.onopen = () => {
                    socket.onclose = () => done({ there: false, untrusted: true, why: `the daemon at ${ws} serves no pages (it closed the connection at once)` })
                    settle = setTimeout(() => done({ there: true }), 150)
                }
                socket.onerror = socket.onclose = () => done({ there: false, why: `nothing listens at ${ws}` })
            })
        },
        async connect() {
            if (!isLoopbackWs(ws)) throw new HostError('refused', `${ws} is not an address on this computer`)
            // A page has nothing to register: its origin is its name.
            // WebSocket only: the WebTransport listener needs a
            // certificate the page pins, which nothing hands it here.
            transport = await connect({ ws, prefer: 'websocket' })
            // An answerer that names another daemon than the one this
            // page met is refused before anything is asked of it. (One
            // that names the same has proved nothing yet: `grant`.)
            const pinned = options.pin?.get()
            if (pinned) {
                const claimed = await claimedIdentity(transport)
                if (claimed && claimed !== pinned) throw mismatch(where, claimed, pinned)
            }
            return transport
        },
        async grant(kind, reason, { path = '/', readOnly = false } = {}) {
            if (!transport) throw new HostError('away', 'not connected to icanhaz')
            // The model's grant carries a budget the consent card shows:
            // an approved address is not a blank cheque on the daemon's key.
            const allow = kind === 'model' ? `state.tokens < ${options.tokenBudget ?? 200_000}` : 'true'
            let reply
            let waited: ReturnType<typeof setTimeout> | undefined
            try {
                // No pairing presented, and the one a reply may carry is
                // dropped: see the head of this file. The wait ends before
                // the broker's own (which answers "rejected" for a person
                // who was never there): nobody answering is said as that.
                const wait = options.consentMs ?? 110_000
                reply = await Promise.race([
                    brokerRequestScoped(transport, want(kind, path, readOnly), { when: 'true', allow }, reason, undefined),
                    new Promise<never>((_, reject) => {
                        waited = setTimeout(
                            () => reject(new HostError('refused', `nobody answered at the tray: icanhaz asked about ${WHAT[kind]} for ${origin} and waited ${Math.round(wait / 1000)} s`, { unanswered: true })),
                            wait,
                        )
                    }),
                ])
            } catch (error) {
                throw asHostError(error, WHAT[kind], origin)
            } finally {
                clearTimeout(waited)
            }
            if (reply.tag !== 'ok') {
                const refusal = denied(kind, reply.val, origin)
                // A page the tray has not met is told which daemon it
                // would be approving the page at (its claim, unproved).
                const claimed = reply.val.tag === 'not-authorized' && options.pin ? await claimedIdentity(transport) : null
                throw claimed ? new HostError(refusal.outcome, `${refusal.message} (the daemon answering there says it is ${shortIdentity(claimed)})`) : refusal
            }
            // The first grant on a connection is what the answerer proves
            // itself with: nothing is mounted, read or written before.
            if (options.pin && proved !== transport) {
                identity = await holdToPin(transport, reply.val.token, options.pin, where)
                proved = transport
            }
            return reply.val.token
        },
    }
}
