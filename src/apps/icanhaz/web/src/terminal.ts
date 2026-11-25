// SPDX-License-Identifier: AGPL-3.0-only
//! The interactive terminal a page opens: the host's login shell in a PTY,
//! through the `terminal` capability. Resource-shaped, like every capability:
//! the grant token is presented once, at `open`, and the `terminal` object it
//! returns is the capability; `attach` runs a session on it, with stdin and a
//! control channel in and the PTY's output out. Closing the handle ends the
//! session and releases the object on the daemon.

import type { Transport } from "./wrpc";
import { Refused, requestTerminalGrant } from "./wrpc";
import { open, terminalAttach } from "./generated/terminal";
import { drop } from "./generated/resources";

/** A live terminal session, for whatever draws it (xterm.js, say).
 *  Resizes go to the daemon as a control frame `[cols u16 BE][rows u16 BE]`. */
export interface TerminalSession {
    /** The shell's output, as bytes (UTF-8, escape sequences and all). */
    onOutput(cb: (bytes: Uint8Array) => void): void;
    /** Keystrokes and pastes. */
    write(data: string): void;
    /** The terminal's new size, in cells. */
    resize(cols: number, rows: number): void;
    /** The shell exited with `code`. */
    onExit(cb: (code: number) => void): void;
    /** End the session and release it on the daemon. */
    close(): void;
}

/** Open an interactive terminal (your login shell) over a [`Transport`]. */
export async function openTerminal(
    transport: Transport,
    opts: { cols: number; rows: number; reason?: string; grant?: string },
): Promise<TerminalSession> {
    // Consent gate: acquire a terminal grant from the broker first (unless the
    // caller already holds one). `open` refuses a token that is not a live
    // terminal grant.
    const grant = opts.grant ?? (await requestTerminalGrant(transport, opts.reason));
    const opened = await open(transport, grant);
    if (opened.tag !== "ok") throw new Refused(`terminal refused: ${opened.val}`, opened.val);
    const terminal = opened.val;
    const session = await terminalAttach(transport, terminal, opts.cols, opts.rows);

    let onOutputCb: ((b: Uint8Array) => void) | undefined;
    let onExitCb: ((code: number) => void) | undefined;
    const outBacklog: Uint8Array[] = [];
    let exited = false;
    let pendingExit: number | null = null;
    let released = false;

    const emitOutput = (b: Uint8Array) => {
        if (onOutputCb) onOutputCb(b);
        else outBacklog.push(b);
    };
    const emitExit = (code: number) => {
        if (exited) return;
        exited = true;
        if (onExitCb) onExitCb(code);
        else pendingExit = code;
    };
    const release = () => {
        if (released) return;
        released = true;
        // Best effort: an unreleased object is reclaimed when the connection closes.
        void drop(transport, terminal).catch(() => {});
    };

    session.onData((chunk) => {
        if (chunk === null) {
            emitExit(0); // the PTY's output ended: the shell exited
            release();
        } else {
            emitOutput(chunk);
        }
    });
    session.onError((e) => {
        console.warn(`terminal session refused: ${e}`);
        // Said in the terminal itself: a session the daemon ended (its
        // grant revoked, the daemon gone) otherwise looks like a shell
        // that exited by itself.
        emitOutput(new TextEncoder().encode(`\r\n[the host ended this terminal: ${e}]\r\n`));
        emitExit(1);
        release();
    });

    // The call closed with the shell still running: the daemon ended it
    // (the grant was revoked) or went away (its shells are its children).
    session.onClose(() => {
        if (exited) return;
        emitOutput(new TextEncoder().encode("\r\n[the host ended this terminal]\r\n"));
        emitExit(1);
        release();
    });

    const enc = new TextEncoder();
    return {
        onOutput(cb) {
            onOutputCb = cb;
            for (const b of outBacklog) cb(b);
            outBacklog.length = 0;
        },
        onExit(cb) {
            onExitCb = cb;
            if (pendingExit !== null) cb(pendingExit);
        },
        write(data) {
            session.stdin(enc.encode(data));
        },
        resize(cols, rows) {
            session.control(new Uint8Array([(cols >> 8) & 0xff, cols & 0xff, (rows >> 8) & 0xff, rows & 0xff]));
        },
        close() {
            // End stdin and control (EOF to the shell), close the session's
            // duplex, and release the terminal object.
            try {
                session.closeStdin();
                session.closeControl();
            } catch { /* ignore */ }
            session.close();
            release();
        },
    };
}
