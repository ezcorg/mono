// SPDX-License-Identifier: AGPL-3.0-only
//! A `VfsInterface` (`@joinezco/storage`'s contract) backed by the host's
//! real `wasi:filesystem@0.2` over wRPC — the seam that lets the markdown-editor /
//! codeblock edit host files remotely, gated + scoped by a NoCap grant.
//!
//! `mount(grant)` exchanges the consented grant for the root descriptor (the host
//! confines it to the grant's subtree — the mediating policy), then every method
//! rides the generated `wasi:filesystem` bindings. Path-only ops (`stat`/`exists`/
//! `unlink`/`mkdir`) use the `*-at` methods, so they open no descriptor.
//!
//! DESCRIPTOR LIFETIME: `readFile`/`writeFile`/`readDir` open a per-op descriptor
//! (and `readDir` a directory-entry-stream). These are guest-exported resources the
//! host holds in its shared-resource table; without a drop they'd accumulate for the
//! connection's life. So each of those ops **drops the handle it opened** when it's
//! done, via `dropHandle` → the host's `icanhaz:nocap/resources@0.1.0#drop` (which
//! evicts the table entry and runs the guest destructor, closing the real fd). The
//! long-lived mount `root` is kept. `watch` is a no-op (wasi:filesystem@0.2 has no
//! change notifications).

import { Refused, type Transport } from "./wrpc";
import * as filesystem from "./generated/filesystem";
import * as fs from "./generated/wasi-filesystem";
import { open as watchOpen, watcherWatch } from "./generated/watch";
import { drop as dropResource } from "./generated/resources";
import { FileType, type VfsInterface } from "@joinezco/storage";

/** `wasi:filesystem` error codes that mean the path is not there. */
const ABSENT = new Set(["no-entry", "not-directory"]);

const td = new TextDecoder();
const te = new TextEncoder();

// wasi:filesystem `open-at`/`*-at` paths are relative to the descriptor.
const rel = (p: string): string => p.replace(/^\/+/, "") || ".";

const fileType = (t: fs.DescriptorType): FileType =>
    t === "directory"
        ? FileType.Directory
        : t === "symbolic-link"
          ? FileType.SymbolicLink
          : t === "regular-file"
            ? FileType.File
            : FileType.Unknown;

const toDate = (d: fs.Datetime | undefined): Date | undefined =>
    d ? new Date(Number(d.seconds) * 1000 + Math.floor(d.nanoseconds / 1e6)) : undefined;

function concat(chunks: Uint8Array[]): Uint8Array {
    const total = chunks.reduce((n, c) => n + c.length, 0);
    const out = new Uint8Array(total);
    let o = 0;
    for (const c of chunks) {
        out.set(c, o);
        o += c.length;
    }
    return out;
}

/** Best-effort drop used internally: a failure is non-fatal — the handle would just
 *  linger until the transport closes (the old behavior) — so we never surface it. */
async function dropHandle(t: Transport, handle: Uint8Array): Promise<void> {
    try {
        await dropResource(t, handle);
    } catch {
        /* best-effort: the handle is still reclaimed when the connection closes */
    }
}

/**
 * Whether `grant` is still a live filesystem grant, asked of the daemon:
 * the root is opened and released again. `false` is the daemon saying no
 * (revoked, expired); a daemon that does not answer throws. For a client
 * that must tell "the grant is gone" from "the daemon is gone" after a
 * file call failed.
 */
export async function filesystemAlive(t: Transport, grant: string): Promise<boolean> {
    const mounted = await filesystem.open(t, grant);
    if (mounted.tag !== "ok") return false;
    await dropHandle(t, mounted.val);
    return true;
}

/**
 * Mount a NoCap filesystem grant and present it as a `VfsInterface`. Throws if the
 * grant is refused at the consent gate.
 */
export async function wrpcFilesystem(t: Transport, grant: string): Promise<VfsInterface> {
    const mounted = await filesystem.open(t, grant);
    if (mounted.tag !== "ok") throw new Refused(`filesystem mount denied: ${mounted.val}`, mounted.val);
    const root = mounted.val; // the grant-scoped root descriptor (an opaque handle)

    const open = async (path: string, openFlags: fs.OpenFlags, flags: fs.DescriptorFlags): Promise<Uint8Array> => {
        const r = await fs.descriptorOpenAt(t, root, {}, rel(path), openFlags, flags);
        if (r.tag !== "ok") throw new Error(`open ${path}: ${r.val}`);
        return r.val;
    };

    const readBytes = async (path: string): Promise<Uint8Array> => {
        const fd = await open(path, {}, { read: true });
        try {
            const chunks: Uint8Array[] = [];
            let offset = 0n;
            for (;;) {
                const r = await fs.descriptorRead(t, fd, 65536n, offset);
                if (r.tag !== "ok") throw new Error(`read ${path}: ${r.val}`);
                const [chunk, eof] = r.val;
                chunks.push(chunk);
                offset += BigInt(chunk.length);
                if (eof) break;
            }
            return concat(chunks);
        } finally {
            await dropHandle(t, fd);
        }
    };

    const writeBytes = async (path: string, bytes: Uint8Array): Promise<void> => {
        // Do NOT open with truncate: it empties the file on disk first, and a native
        // watcher (rust-analyzer's cargo-check/flycheck) can read that empty window and
        // cache a bogus error (e.g. "main function not found"). Instead overwrite in place,
        // then set-size to trim any leftover tail — the file is never empty on disk.
        const fd = await open(path, { create: true, truncate: false }, { read: true, write: true });
        try {
            let offset = 0n;
            const len = BigInt(bytes.length);
            while (offset < len) {
                const r = await fs.descriptorWrite(t, fd, bytes.subarray(Number(offset)), offset);
                if (r.tag !== "ok") throw new Error(`write ${path}: ${r.val}`);
                if (r.val === 0n) break; // guard against a 0-byte write looping forever
                offset += r.val;
            }
            // Trim to the exact length (removes any tail left when overwriting longer content).
            const s = await fs.descriptorSetSize(t, fd, len);
            if (s.tag !== "ok") throw new Error(`set-size ${path}: ${s.val}`);
        } finally {
            await dropHandle(t, fd);
        }
    };

    return {
        async readFile(path) {
            return td.decode(await readBytes(path));
        },

        async writeFile(path, data) {
            await writeBytes(path, te.encode(data));
        },

        readBytes,
        writeBytes,

        // Both paths are under the same grant-scoped root, so the host's jail
        // confines the move to it.
        async rename(oldPath, newPath) {
            const r = await fs.descriptorRenameAt(t, root, rel(oldPath), root, rel(newPath));
            if (r.tag !== "ok") throw new Error(`rename ${oldPath} -> ${newPath}: ${r.val}`);
        },

        // Native change events via the host `watch` capability (a `notify` watcher
        // under the grant's jail). A `watcher` object is opened for the grant,
        // and one watch runs on it. Events arrive framed as [kind u8][len u16 BE][path]
        // and are decoded here into codeblock's {eventType, filename} stream. The
        // watch stops and the object is released when this generator returns.
        async *watch(path, options) {
            const signal = options?.signal;
            const watcher = await watchOpen(t, grant);
            if (watcher.tag !== "ok") throw new Error(`watch refused: ${watcher.val}`);
            const session = await watcherWatch(t, watcher.val, rel(path), true);
            const events: Array<{ eventType: "rename" | "change"; filename: string }> = [];
            let buf: Uint8Array = new Uint8Array(0);
            let ended = false;
            let wake: (() => void) | undefined;

            session.onData((chunk) => {
                if (chunk === null) {
                    ended = true;
                } else {
                    buf = concat([buf, chunk]);
                    while (buf.length >= 3) {
                        const len = (buf[1]! << 8) | buf[2]!;
                        if (buf.length < 3 + len) break;
                        events.push({
                            eventType: buf[0] === 0 ? "rename" : "change",
                            filename: td.decode(buf.subarray(3, 3 + len)),
                        });
                        buf = buf.subarray(3 + len);
                    }
                }
                wake?.();
            });
            const onAbort = () => {
                ended = true;
                session.close();
                wake?.();
            };
            signal?.addEventListener("abort", onAbort, { once: true });

            try {
                while (!ended || events.length) {
                    if (events.length) {
                        yield events.shift()!;
                        continue;
                    }
                    await new Promise<void>((resolve) => {
                        wake = resolve;
                    });
                    wake = undefined;
                }
            } finally {
                signal?.removeEventListener("abort", onAbort);
                session.close();
                await dropHandle(t, watcher.val);
            }
        },

        async mkdir(path, options) {
            const target = rel(path);
            if (!options.recursive) {
                const r = await fs.descriptorCreateDirectoryAt(t, root, target);
                if (r.tag !== "ok") throw new Error(`mkdir ${path}: ${r.val}`);
                return;
            }
            let acc = "";
            for (const part of target.split("/").filter(Boolean)) {
                acc = acc ? `${acc}/${part}` : part;
                const r = await fs.descriptorCreateDirectoryAt(t, root, acc);
                if (r.tag !== "ok" && r.val !== "exist") throw new Error(`mkdir ${acc}: ${r.val}`);
            }
        },

        async readDir(path) {
            const p = rel(path);
            // `.` reuses the long-lived mount root (don't drop it); any other path
            // opens a fresh directory descriptor that we drop when done.
            const dir = p === "." ? root : await open(path, { directory: true }, { read: true });
            try {
                const sr = await fs.descriptorReadDirectory(t, dir);
                if (sr.tag !== "ok") throw new Error(`readDir ${path}: ${sr.val}`);
                const stream = sr.val;
                try {
                    const out: [string, FileType][] = [];
                    for (;;) {
                        const er = await fs.directoryEntryStreamReadDirectoryEntry(t, stream);
                        if (er.tag !== "ok") throw new Error(`readDir ${path}: ${er.val}`);
                        const entry = er.val; // option<directory-entry>
                        if (entry === undefined) break;
                        out.push([entry.name, fileType(entry.type)]);
                    }
                    return out;
                } finally {
                    await dropHandle(t, stream); // the directory-entry-stream
                }
            } finally {
                if (dir !== root) await dropHandle(t, dir);
            }
        },

        // "Not there" is one answer the daemon gives by name (`no-entry`,
        // or a folder on the way that is a file). Anything else (access
        // refused: the grant revoked) is thrown: a caller that read every
        // failure as "not there" would take a revocation for the files
        // having been deleted.
        async exists(path) {
            const r = await fs.descriptorStatAt(t, root, {}, rel(path));
            if (r.tag === "ok") return true;
            if (ABSENT.has(String(r.val))) return false;
            throw new Error(`stat ${path}: ${r.val}`);
        },

        async stat(path) {
            const r = await fs.descriptorStatAt(t, root, {}, rel(path));
            if (r.tag !== "ok") {
                if (ABSENT.has(String(r.val))) return null;
                throw new Error(`stat ${path}: ${r.val}`);
            }
            const s = r.val;
            return {
                name: path,
                size: Number(s.size),
                type: fileType(s.type),
                atime: toDate(s.dataAccessTimestamp),
                mtime: toDate(s.dataModificationTimestamp),
                ctime: toDate(s.statusChangeTimestamp),
            };
        },

        async unlink(path) {
            const r = await fs.descriptorUnlinkFileAt(t, root, rel(path));
            if (r.tag !== "ok") throw new Error(`unlink ${path}: ${r.val}`);
        },
    };
}
