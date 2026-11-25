// SPDX-License-Identifier: AGPL-3.0-only
/**
 * eznote's link to the user's icanhaz daemon, for the SDK that chooses the
 * editor's host (`@joinezco/icanhaz-sdk`; the design is
 * docs/agent-2026-11-13/sdk.md).
 *
 * The page cannot reach the daemon itself: a webview opens no Unix
 * socket, and its origin is every Tauri application's. The Rust side
 * (`src-tauri/src/icanhaz.rs`, the `icanhaz` plugin) dials the daemon's
 * own socket and proves eznote's key; from here on it only carries byte
 * streams, and this page speaks the daemon's protocol with the client a
 * browser page uses. What needs eznote's standing as an application (the
 * registration, its grants) is asked of the Rust side by name.
 *
 * A note's script runs in this page, so the Rust side takes little on
 * the page's word: the notes' folder and whether it is only read are the
 * launch's, the words at the tray are fixed there, and the window is held
 * there to the one host it chose (`src-tauri/src/windows.rs`).
 */
import { Channel, invoke } from '@tauri-apps/api/core'
import { HostError, relayTransport, type DaemonLink, type Outcome, type RelayPipe } from '@joinezco/icanhaz-sdk'

/** What the Rust side rejects with (`Failure` there). */
type Failure = { outcome: Outcome | 'unanswered'; message: string; served?: string }

const isFailure = (value: unknown): value is Failure =>
    typeof value === 'object' && value !== null && 'outcome' in value && 'message' in value

/** A rejected command as the SDK's error. Anything that is not the Rust
 *  side's own `Failure` (the IPC itself failing) is the daemon not
 *  reached. */
const failed = (error: unknown): HostError =>
    !isFailure(error)
        ? new HostError('away', `eznote could not reach icanhaz (${String(error)})`)
        : // Nobody answered at the tray: no host, and not a refusal to remember.
          error.outcome === 'unanswered'
          ? new HostError('refused', error.message, { unanswered: true })
          : new HostError(error.outcome, error.message)

/** A raw channel message as it arrives (see `terminal.ts`). */
function bytesOf(message: unknown): Uint8Array {
    if (message instanceof ArrayBuffer) return new Uint8Array(message)
    if (ArrayBuffer.isView(message)) return new Uint8Array(message.buffer, message.byteOffset, message.byteLength)
    if (Array.isArray(message)) return Uint8Array.from(message as number[])
    return new Uint8Array()
}

type Ended = { how: 'end' } | { how: 'error'; why: string }

/** The Rust side's streams as the SDK's pipe: one stream per call. */
const pipe: RelayPipe = {
    async open(first, on, options) {
        const bytes = new Channel<unknown>((message) => on.bytes(bytesOf(message)))
        const ended = new Channel<Ended>((how) => (how.how === 'end' ? on.end() : on.error(new Error(how.why))))
        let id: number
        try {
            id = await invoke<number>('plugin:icanhaz|open', { first: Array.from(first), end: options?.end === true, bytes, ended })
        } catch (error) {
            throw failed(error)
        }
        return {
            write: (data) => invoke<void>('plugin:icanhaz|write', { id, data: Array.from(data) }).catch((error) => Promise.reject(failed(error))),
            end: () => invoke<void>('plugin:icanhaz|end', { id }),
            close: () => void invoke('plugin:icanhaz|close', { id }).catch(() => {}),
        }
    },
}

type Probe = { there: boolean; why: string; untrusted: boolean; fingerprint: string }

/** eznote at the daemon on this computer. */
export function tauriDaemon(): DaemonLink {
    let fingerprint = ''
    return {
        label: 'icanhaz on this computer',
        asker: 'eznote',
        // What the tray shows beside the name when it asks: a person
        // approving "eznote" checks it is this one.
        proof: async () => (fingerprint ? `The key it shows for eznote should read ${fingerprint}` : undefined),
        async probe() {
            const found = await invoke<Probe>('plugin:icanhaz|probe')
            fingerprint = found.fingerprint
            return found.there ? { there: true } : { there: false, why: found.why, untrusted: found.untrusted }
        },
        async connect() {
            await invoke<void>('plugin:icanhaz|connect').catch((error) => Promise.reject(failed(error)))
            return relayTransport(pipe)
        },
        // The notes' own grant: the folder is the launch's, placed under
        // the daemon's root on the Rust side, which then holds this
        // window to the daemon.
        async files({ tree, fresh, served }) {
            try {
                const given = await invoke<{ token: string; root: string; served: string }>('plugin:icanhaz|files', { tree, fresh })
                served?.(given.served)
                return given
            } catch (error) {
                // The daemon's root, when the refusal knows it; forgotten
                // when what was remembered turned out not to be so.
                if (isFailure(error) && error.outcome === 'lacking') served?.(error.served ?? null)
                throw failed(error)
            }
        },
        // A terminal's or the model's; the words at the tray are the Rust
        // side's, so the reason given here goes nowhere.
        grant: (kind) => invoke<string>('plugin:icanhaz|grant', { kind }).catch((error) => Promise.reject(failed(error))),
    }
}
