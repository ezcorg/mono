// SPDX-License-Identifier: AGPL-3.0-only
import type { TerminalHost } from "@joinezco/markdown-editor";
import { connect, type ConnectOptions } from "./wrpc";
import { openTerminal } from "./terminal";

/**
 * The markdown editor's `terminal` option over `icanhazd`: each terminal
 * block (a ```` ```terminal ```` fence, drawn by the editor as a code window
 * with xterm.js in it) opens its own session to your login shell on the
 * host, through the consent-gated `terminal` capability, over wRPC
 * (WebTransport, else WebSocket).
 *
 *   createEditor({ terminal: icanhazTerminal({ ws: "ws://127.0.0.1:7777" }) })
 *
 * `cwd` (the note's folder) is ignored: the daemon starts the shell where
 * it chooses (the host user's home), and a page does not pick the host's
 * directories.
 *
 * The block itself, and the xterm.js that draws it, are the editor's
 * (`@joinezco/markdown-editor`'s terminal.ts): this is only the handle
 * factory.
 */
export const icanhazTerminal = (conn: ConnectOptions): TerminalHost => ({
  open: async (req) => openTerminal(await connect(conn), { cols: req.cols, rows: req.rows }),
});
