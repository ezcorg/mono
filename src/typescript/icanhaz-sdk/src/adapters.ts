// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The daemon's client in the editor's types (host review 24, HF11).
 *
 * `@joinezco/icanhaz-web` is the daemon's browser client and is typed by
 * nothing but the daemon's capabilities: a model is its `Model`, a
 * terminal its `TerminalSession`. The editor has interfaces of its own
 * for the same two things (`Inference`, `TerminalHost`). Saying that one
 * is the other is this package's to do, since it is the one that depends
 * on both: icanhaz does not know the editor.
 *
 * Each adapter is a line, and that is the point: the compiler checks
 * here, where both are in view, that the daemon's shapes still satisfy
 * the editor's.
 */
import type { Inference, TerminalHost } from '@joinezco/markdown-editor'
import { connect, openModel, openTerminal, type ConnectOptions, type ModelOptions, type Transport } from '@joinezco/icanhaz-web'

/** The daemon's `inference` capability as the editor's `Inference`.
 *  `grant` is called once, the first time the editor asks. */
export const editorInference = (transport: Transport, grant: () => Promise<string>, options: ModelOptions = {}): Inference => openModel(transport, grant, options)

/**
 * The editor's `terminal` option over a daemon a page reaches by itself:
 * each terminal block (a ```` ```terminal ```` fence, drawn by the editor
 * with xterm.js) opens its own session to the login shell on the host,
 * through the consent-gated `terminal` capability.
 *
 *   createEditor({ terminal: icanhazTerminal({ ws: "ws://127.0.0.1:7777" }) })
 *
 * `cwd` (the note's folder) is ignored: the daemon starts the shell where
 * it chooses, and a page does not pick the host's directories.
 *
 * For an embedder that wants a terminal alone. A shell that takes its
 * files and model from the daemon too uses `chooseHost` (one host for
 * everything), whose host carries its terminals.
 */
export const icanhazTerminal = (conn: ConnectOptions): TerminalHost => ({
    open: async (request) => openTerminal(await connect(conn), { cols: request.cols, rows: request.rows }),
})
