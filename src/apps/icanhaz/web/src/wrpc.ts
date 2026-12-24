// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Minimal wRPC client for *simple* functions (string / list<u8> / result; no
 * resources or streams), over either transport the browser offers:
 *
 *   - **WebTransport** (HTTP/3 / QUIC) — primary; one QUIC bidi stream per
 *     invocation, EOF = stream FIN.
 *   - **WebSocket** — fallback (older iOS, etc.); one connection per invocation,
 *     EOF = an empty-text frame.
 *
 * Both speak the *identical* wRPC framing (`src/rust/wrpc/SPEC.md`, "Framed
 * stream specification"); they differ only in how a duplex stream is obtained
 * and how EOF is signalled. So all the encoding below is shared; only the
 * `Transport.exchange` adapters differ. The same code runs in the browser and in
 * Node ≥22 (which has `WebSocket` but not `WebTransport`, so `connect()` falls
 * back there automatically).
 *
 *   request  : [0x01 VERSION][instance: name][func: name] then frames
 *   response : frames
 *   frame    : [path: list<u32>][data: list<u8>]; empty data closes the path
 *   name/string = LEB128+UTF-8 · list<u8> = LEB128+raw · result = 0x00 ok / 0x01 err
 *
 * The parameters (and the results) are the data of the root path `[]`, which is
 * closed after them. wRPC lets a stream carry several invocations in turn; here,
 * as at the daemon, one stream carries one.
 */

/** The version byte a request begins with. */
const VERSION = 0x01;

// ---- codec (shared by both transports) -------------------------------------

// Unsigned LEB128. BigInt internally so it's correct for the full u64 range (the
// old number-based version capped at 32 bits and silently corrupted larger
// values). `readLeb128` narrows to a JS number — fine for lengths/discriminants
// and ≤32-bit ints — while `readLeb128Big` keeps the bigint for u64.
export function leb128(n: number | bigint): number[] {
    let v = BigInt(n);
    if (v < 0n) throw new RangeError(`leb128 expects a non-negative integer, got ${v}`);
    const out: number[] = [];
    do {
        let byte = Number(v & 0x7fn);
        v >>= 7n;
        if (v !== 0n) byte |= 0x80;
        out.push(byte);
    } while (v !== 0n);
    return out;
}
export function readLeb128Big(b: Uint8Array, o: number): [bigint, number] {
    let result = 0n;
    let shift = 0n;
    let p = o;
    let byte: number;
    do {
        byte = b[p++]!;
        result |= BigInt(byte & 0x7f) << shift;
        shift += 7n;
    } while (byte & 0x80);
    return [result, p];
}
export function readLeb128(b: Uint8Array, o: number): [number, number] {
    const [v, p] = readLeb128Big(b, o);
    return [Number(v), p];
}

const TE = new TextEncoder();
const TD = new TextDecoder();

export function encodeString(s: string): number[] {
    const u = TE.encode(s);
    return [...leb128(u.length), ...u];
}
export function encodeBytes(b: Uint8Array): number[] {
    return [...leb128(b.length), ...b];
}
export function readString(b: Uint8Array, o: number): [string, number] {
    const [len, p] = readLeb128(b, o);
    return [TD.decode(b.subarray(p, p + len)), p + len];
}
export function readBytes(b: Uint8Array, o: number): [Uint8Array, number] {
    const [len, p] = readLeb128(b, o);
    return [b.subarray(p, p + len), p + len];
}

// ---- additional primitive codecs (for generated bindings) ------------------
// Wire format per wrpc-core `value.rs`: bool/u8/s8 = one raw byte; u16..u64
// = unsigned LEB128; s16..s64 = signed LEB128; char = raw UTF-8 (NOT a LEB128
// code point); f32/f64 = fixed little-endian; flags = ceil(n/8) little-endian
// bytes (emitted inline by the generator).

export function readBool(b: Uint8Array, o: number): [boolean, number] {
    return [b[o] !== 0, o + 1];
}
export function readU8(b: Uint8Array, o: number): [number, number] {
    return [b[o]!, o + 1];
}
export function readS8(b: Uint8Array, o: number): [number, number] {
    const v = b[o]!;
    return [v >= 0x80 ? v - 0x100 : v, o + 1];
}
// `char` is one UTF-8 scalar value, unprefixed; the lead byte gives its length.
export function encChar(s: string): number[] {
    return [...TE.encode(s)];
}
export function readChar(b: Uint8Array, o: number): [string, number] {
    const lead = b[o]!;
    const len = lead < 0x80 ? 1 : lead < 0xe0 ? 2 : lead < 0xf0 ? 3 : 4;
    return [TD.decode(b.subarray(o, o + len)), o + len];
}
export function sleb128(n: number | bigint): number[] {
    let v = BigInt(n);
    const out: number[] = [];
    for (;;) {
        const byte = Number(v & 0x7fn);
        v >>= 7n; // BigInt `>>` is arithmetic (sign-extending)
        const signBit = byte & 0x40;
        if ((v === 0n && !signBit) || (v === -1n && signBit)) {
            out.push(byte);
            return out;
        }
        out.push(byte | 0x80);
    }
}
export function readSleb128Big(b: Uint8Array, o: number): [bigint, number] {
    let result = 0n;
    let shift = 0n;
    let p = o;
    let byte: number;
    do {
        byte = b[p++]!;
        result |= BigInt(byte & 0x7f) << shift;
        shift += 7n;
    } while (byte & 0x80);
    if (byte & 0x40) result |= -1n << shift; // sign-extend
    return [result, p];
}
export function readSleb128(b: Uint8Array, o: number): [number, number] {
    const [v, p] = readSleb128Big(b, o);
    return [Number(v), p];
}
export function encF32(v: number): number[] {
    const a = new Uint8Array(4);
    new DataView(a.buffer).setFloat32(0, v, true);
    return [...a];
}
export function readF32(b: Uint8Array, o: number): [number, number] {
    return [new DataView(b.buffer, b.byteOffset + o, 4).getFloat32(0, true), o + 4];
}
export function encF64(v: number): number[] {
    const a = new Uint8Array(8);
    new DataView(a.buffer).setFloat64(0, v, true);
    return [...a];
}
export function readF64(b: Uint8Array, o: number): [number, number] {
    return [new DataView(b.buffer, b.byteOffset + o, 8).getFloat64(0, true), o + 8];
}

export type Result<T> = { ok: T } | { err: string };

function concat(a: Uint8Array, b: Uint8Array): Uint8Array<ArrayBuffer> {
    const out = new Uint8Array(a.length + b.length);
    out.set(a);
    out.set(b, a.length);
    return out;
}

/**
 * `name`, an interface with its version (`wasi:filesystem/types@0.2.12`), as a
 * call names it on the wire: the version's compatible part alone
 * (`wasi:filesystem/types@0.2`). A pre-release, a `0.0.x` and anything that is
 * not a version stay whole. (The daemon's `canonical_instance`, in TypeScript.)
 */
export function canonicalInstance(name: string): string {
    const at = name.indexOf("@");
    if (at < 0) return name;
    const id = name.slice(0, at);
    const release = name.slice(at + 1).split("+", 1)[0]!; // no build metadata
    if (release.includes("-")) return `${id}@${release}`;
    const version = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(release);
    if (!version) return name;
    const [, major, minor] = version;
    if (major !== "0") return `${id}@${major}`;
    return minor === "0" ? `${id}@${release}` : `${id}@0.${minor}`;
}

/** An invocation up to and including its parameters: the version, the header,
 *  the root's data and the empty frame that closes it. (No parameters: the
 *  closing frame alone, since an empty frame *is* the close.) */
function requestHead(instance: string, func: string, params: number[]): Uint8Array {
    const data = new Uint8Array(params);
    return new Uint8Array([
        VERSION,
        ...encodeString(canonicalInstance(instance)),
        ...encodeString(func),
        ...(data.length ? encodeFrame([], data) : []),
        ...encodeFrame([], NOTHING),
    ]);
}

/** The daemon said no to something a grant was presented for (`open` on a
 *  revoked or wrong token, a session it would not start). `reason` is the
 *  daemon's own sentence; `message` reads as it always did. Typed, so a
 *  caller tells "the daemon refused" from "the daemon is not there"
 *  ([`Unreachable`]) without reading words. */
export class Refused extends Error {
    readonly reason: string;
    constructor(message: string, reason: string) {
        super(message);
        this.name = "Refused";
        this.reason = reason;
    }
}

/** What was asked of a capability failed on its own account (a model's
 *  provider answered with an error): the daemon neither refused nor went
 *  away, and asking its person again would change nothing. */
export class Failed extends Error {
    constructor(message: string) {
        super(message);
        this.name = "Failed";
    }
}

/** The daemon could not be reached, or its connection died under a call:
 *  no socket, a socket that closed. Never the daemon's answer. */
export class Unreachable extends Error {
    constructor(message: string) {
        super(message);
        this.name = "Unreachable";
    }
}

/** The daemon answered a call by closing it without a reply: wRPC carries no
 *  error frame, so a call it refused before running (an unknown or released
 *  handle, a chain that is gone) or that failed in the host ends this way.
 *  The reason is in the daemon's log. */
export class NoReply extends Error {
    constructor() {
        super("the daemon closed the call without a reply (refused or failed; see its log)");
        this.name = "NoReply";
    }
}

/** The value a whole reply carries: the data of its root, which the reply must
 *  close. One that ends before that (at once, or part-way) is [`NoReply`]: the
 *  call was refused, or failed. */
export function resultValue(resp: Uint8Array): Uint8Array {
    const parser = new FrameParser();
    parser.push(resp);
    let value: Uint8Array = NOTHING;
    for (const { path, data } of parser.frames()) {
        if (path.length !== 0) throw new Error("the daemon sent a stream where a plain reply was due");
        if (data.length === 0) return value;
        value = value.length ? concat(value, data) : data;
    }
    throw new NoReply();
}
export function readList<T>(b: Uint8Array, o: number, readItem: (b: Uint8Array, o: number) => [T, number]): [T[], number] {
    const [len, p0] = readLeb128(b, o);
    let p = p0;
    const out: T[] = [];
    for (let i = 0; i < len; i++) {
        const [v, np] = readItem(b, p);
        out.push(v);
        p = np;
    }
    return [out, p];
}

// ---- transports ------------------------------------------------------------

/** One invocation: send the request `frame` (+EOF), resolve the full response bytes. */
export interface Transport {
    /** `relay`: carried by a native shell's own side over the daemon's
     *  Unix socket (`@joinezco/icanhaz-sdk`'s `relayTransport`). */
    readonly kind: "webtransport" | "websocket" | "relay";
    exchange(frame: Uint8Array): Promise<Uint8Array>;
    /** Open a persistent duplex byte channel for a streaming invocation. */
    openDuplex(): Promise<Duplex>;
    close(): void;
}

/** A persistent bidirectional byte channel for one streaming invocation — a
 *  WebSocket connection or a WebTransport bidi stream. */
export interface Duplex {
    write(bytes: Uint8Array): void;
    onBytes(cb: (bytes: Uint8Array) => void): void;
    onClose(cb: () => void): void;
    /** Half-close our write side (the wRPC end-of-input signal). */
    closeWrite(): void;
    close(): void;
}

// ---- WebSocket transport: a stream-mux over ONE persistent socket ----------
// Every invocation (simple `exchange` + streaming `openDuplex`) is an id-tagged virtual
// byte-stream multiplexed over a single WebSocket — mirroring how WebTransport multiplexes bidi
// streams over one QUIC session (serve_webtransport_all's accept_bi loop). This removes the old
// one-socket-per-invocation model whose per-call handshake (~10ms+, far worse on Firefox)
// dominated every fs op. Wire framing, per WS BINARY message: [stream_id u32 LE][kind u8][payload]
// — kind 0 = data, 1 = end (this direction's EOF). No text frames.
const MUX_DATA = 0;
const MUX_END = 1;

interface MuxStream {
    onBytes(b: Uint8Array): void;
    onEnd(): void; // peer half-closed its write side (its EOF)
    onError(e: Error): void; // the socket failed/closed
}

/** How long a WebSocket may take to open before its calls fail as
 *  unreachable. Loopback and a tailnet answer in milliseconds; a person is
 *  never waited for here (consent is asked on an open socket). */
export const OPEN_DEADLINE_MS = 5000;

export class WebSocketTransport implements Transport {
    readonly kind = "websocket";
    private readonly url: string;
    private sock: WebSocket | null = null;
    private opening: Promise<WebSocket> | null = null;
    private nextId = 1;
    private readonly streams = new Map<number, MuxStream>();
    private shut = false;

    constructor(url: string) {
        this.url = url;
    }

    /** The shared socket, (re)connecting on demand. */
    private socket(): Promise<WebSocket> {
        if (this.sock && this.sock.readyState === WebSocket.OPEN) return Promise.resolve(this.sock);
        if (this.shut) return Promise.reject(new Unreachable("transport closed"));
        if (this.opening) return this.opening;
        // Each attempt settles itself, once, and touches the transport's
        // state only while it is still the attempt in hand. A failed
        // attempt's `close` arrives after its `error`, in a task of its
        // own: by then a later call may have started the next attempt,
        // and clearing *that* one's place left it never rejected (every
        // call after a daemon died under one hung for ever in a browser).
        const opening = new Promise<WebSocket>((resolve, reject) => {
            const ws = new WebSocket(this.url);
            ws.binaryType = "arraybuffer";
            let pending = true;
            const settle = (): boolean => {
                if (!pending) return false;
                pending = false;
                clearTimeout(unanswered);
                if (this.opening === opening) this.opening = null;
                return true;
            };
            // The upgrade is bounded: a port can accept and never answer
            // (a listener nobody serves), and without a bound every call
            // would wait on it, neither failing nor done.
            const unanswered = setTimeout(() => {
                if (!settle()) return;
                reject(new Unreachable(`nothing answered the WebSocket upgrade in ${OPEN_DEADLINE_MS / 1000} s`));
                try { ws.close(); } catch { /* never opened */ }
            }, OPEN_DEADLINE_MS);
            // The socket that carried calls is gone: they fail. (Not for
            // an attempt that never opened: it carried none, and the
            // calls in the table are then another socket's.)
            const gone = (why: string) => {
                if (settle()) reject(new Unreachable(why));
                if (this.sock !== ws) return;
                this.sock = null;
                this.failAll(new Unreachable(why));
            };
            ws.addEventListener("open", () => {
                if (!settle()) return;
                this.sock = ws;
                resolve(ws);
            }, { once: true });
            ws.addEventListener("error", () => gone("WebSocket error"));
            ws.addEventListener("close", () => gone("WebSocket closed"));
            ws.addEventListener("message", (e) => this.dispatch(e.data));
        });
        this.opening = opening;
        return opening;
    }

    private failAll(err: Error): void {
        const streams = [...this.streams.values()];
        this.streams.clear();
        for (const s of streams) s.onError(err);
    }

    private dispatch(data: unknown): void {
        if (!(data instanceof ArrayBuffer) || data.byteLength < 5) return;
        const view = new DataView(data);
        const id = view.getUint32(0, true);
        const kind = view.getUint8(4);
        const s = this.streams.get(id);
        if (!s) return;
        if (kind === MUX_DATA) s.onBytes(new Uint8Array(data, 5));
        else if (kind === MUX_END) s.onEnd();
    }

    /** @internal — frame + send on the shared socket (no-op if it's gone). */
    sendFrame(ws: WebSocket, id: number, kind: number, payload?: Uint8Array): void {
        if (ws.readyState !== WebSocket.OPEN) return;
        const n = payload ? payload.length : 0;
        const buf = new Uint8Array(5 + n);
        const view = new DataView(buf.buffer);
        view.setUint32(0, id, true);
        view.setUint8(4, kind);
        if (payload && n) buf.set(payload, 5);
        ws.send(buf);
    }

    /** @internal */
    register(id: number, s: MuxStream): void { this.streams.set(id, s); }
    /** @internal */
    unregister(id: number): void { this.streams.delete(id); }

    async exchange(frame: Uint8Array): Promise<Uint8Array> {
        const ws = await this.socket();
        const id = this.nextId++;
        return new Promise<Uint8Array>((resolve, reject) => {
            let resp = new Uint8Array(0);
            this.streams.set(id, {
                onBytes: (b) => { resp = concat(resp, b); },
                onEnd: () => { this.streams.delete(id); resolve(resp); },
                onError: (e) => { this.streams.delete(id); reject(e); },
            });
            this.sendFrame(ws, id, MUX_DATA, frame);
            this.sendFrame(ws, id, MUX_END); // our input EOF
        });
    }

    async openDuplex(): Promise<Duplex> {
        const ws = await this.socket();
        return new MuxDuplex(this, ws, this.nextId++);
    }

    close(): void {
        this.shut = true;
        this.failAll(new Unreachable("transport closed"));
        if (this.sock) { try { this.sock.close(); } catch { /* ignore */ } this.sock = null; }
    }
}

/** A streaming invocation carried as one mux stream over the shared WebSocket. */
class MuxDuplex implements Duplex {
    private bytesCb: ((b: Uint8Array) => void) | null = null;
    private closeCb: (() => void) | null = null;
    private backlog: Uint8Array[] = [];
    private closed = false;
    private writeClosed = false;
    constructor(
        private readonly t: WebSocketTransport,
        private readonly ws: WebSocket,
        private readonly id: number,
    ) {
        this.t.register(this.id, {
            onBytes: (b) => (this.bytesCb ? this.bytesCb(b) : this.backlog.push(b)),
            onEnd: () => this.fireClose(),
            onError: () => this.fireClose(),
        });
    }
    private fireClose(): void {
        if (this.closed) return;
        this.closed = true;
        this.closeCb?.();
    }
    write(bytes: Uint8Array): void { this.t.sendFrame(this.ws, this.id, MUX_DATA, bytes); }
    onBytes(cb: (b: Uint8Array) => void): void {
        this.bytesCb = cb;
        for (const b of this.backlog) cb(b);
        this.backlog = [];
    }
    onClose(cb: () => void): void {
        this.closeCb = cb;
        if (this.closed) cb();
    }
    closeWrite(): void {
        if (this.writeClosed) return;
        this.writeClosed = true;
        this.t.sendFrame(this.ws, this.id, MUX_END);
    }
    close(): void { this.closeWrite(); this.t.unregister(this.id); }
}

/** WebTransport (QUIC) — one session, a bidi stream per invocation; EOF = stream FIN. */
export class WebTransportTransport implements Transport {
    readonly kind = "webtransport";
    private readonly wt: WebTransport;

    private constructor(wt: WebTransport) {
        this.wt = wt;
    }

    /** Open a session. `certHashes` pins a self-signed dev cert (sha-256 of the DER). */
    static async connect(url: string, certHashes?: Uint8Array[]): Promise<WebTransportTransport> {
        const opts =
            certHashes && certHashes.length
                ? { serverCertificateHashes: certHashes.map((h) => ({ algorithm: "sha-256", value: new Uint8Array(h) })) }
                : undefined;
        const wt = new WebTransport(url, opts);
        await wt.ready;
        return new WebTransportTransport(wt);
    }

    async exchange(frame: Uint8Array): Promise<Uint8Array> {
        const stream = await this.wt.createBidirectionalStream();
        const writer = stream.writable.getWriter();
        // Not awaited: the daemon reads one invocation and lets go of its read
        // side, which fails a FIN still on its way though the call was served.
        // Whether it was is told by what comes back.
        writer.write(frame).catch(() => {});
        writer.close().catch(() => {}); // FIN = end of request
        const reader = stream.readable.getReader();
        let resp = new Uint8Array(0);
        for (;;) {
            const { value, done } = await reader.read();
            // Copy: the WebTransport reader yields `Uint8Array<ArrayBufferLike>`.
            if (value) resp = concat(resp, new Uint8Array(value));
            if (done) break;
        }
        return resp;
    }

    async openDuplex(): Promise<Duplex> {
        const stream = await this.wt.createBidirectionalStream();
        return new WtDuplex(stream);
    }

    close(): void {
        try { this.wt.close(); } catch { /* ignore */ }
    }
}

export interface ConnectOptions {
    /** WebSocket URL (fallback), e.g. `ws://host:7777`. */
    ws: string;
    /** WebTransport URL (primary), e.g. `https://host:7778`. */
    wt?: string;
    /** sha-256 hashes of the server cert (for pinning a self-signed WebTransport cert). */
    certHashes?: Uint8Array[];
    /** Force a transport, skipping feature detection (useful for testing). */
    prefer?: "webtransport" | "websocket";
}

/** Pick a transport: WebTransport when available + configured, else WebSocket. */
export async function connect(opts: ConnectOptions): Promise<Transport> {
    const hasWt = typeof (globalThis as { WebTransport?: unknown }).WebTransport !== "undefined";
    const wantWt = opts.prefer !== "websocket" && !!opts.wt && hasWt;
    if (wantWt) {
        let wt: Transport | undefined;
        try {
            wt = await WebTransportTransport.connect(opts.wt!, opts.certHashes);
            // A session that opens is not yet a session that is served: a daemon
            // that cannot place this browser's QUIC socket (one bound and not
            // connected, as Firefox's is) refuses it, and an older daemon did so
            // only after answering the CONNECT. So the first call is made here,
            // and a session that does not answer it is dropped for the WebSocket.
            await Promise.race([
                invoke(wt, BROKER_INSTANCE, "identity", []),
                new Promise((_, reject) => setTimeout(() => reject(new Error("the WebTransport session did not answer")), 5000)),
            ]);
            return wt;
        } catch (e) {
            try { wt?.close(); } catch { /* already gone */ }
            if (opts.prefer === "webtransport") throw e;
            // otherwise fall through to the WebSocket fallback
        }
    }
    return new WebSocketTransport(opts.ws);
}

// ---- typed capability client ----------------------------------------------

export function invoke(t: Transport, instance: string, func: string, params: number[]): Promise<Uint8Array> {
    return t.exchange(requestHead(instance, func, params));
}

// ---- consent broker --------------------------------------------------------
//
// Before using a capability you must hold a grant for it. `broker.request(want,
// reason)` raises a consent decision on the host and returns an unforgeable
// bearer token (or a denial); the capability calls then present that token.

const BROKER_INSTANCE = "icanhaz:nocap/broker@0.1.0";

/** Encode `capability-kind::terminal(terminal-request{ shell: none, jailed })`. */
function encodeTerminalWant(jailed: boolean): number[] {
    // variant disc 3 = terminal; payload = { shell: option<string> (none=0), jailed: bool }.
    return [...leb128(3), 0x00, jailed ? 1 : 0];
}

/** Decode `result<string, denied>` — the grant token, or a denial reason. */
/** Encode `capability-kind::filesystem(fs-request{ roots:[{path:"/jail/", rights}] })`. */
function encodeFilesystemWant(): number[] {
    const READ = 1, WRITE = 2, CREATE = 4, WATCH = 16; // fs-rights flags (bitset)
    return [
        ...leb128(0),                     // variant disc 0 = filesystem
        ...leb128(1),                     // roots: 1 entry
        ...encodeString("/jail/"),        //   path-grant.path
        ...leb128(READ | WRITE | CREATE | WATCH), //   path-grant.rights
    ];
}

/** Encode `capability-kind::process(process-request{ image, args, guest-chooses-argv })`. */
function encodeProcessWant(image: string, args: string[], guestChoosesArgv: boolean): number[] {
    // variant disc 2 = process; payload = { image: string, args: list<string>, guest-chooses-argv: bool }.
    const argsEnc: number[] = [...leb128(args.length)];
    for (const a of args) argsEnc.push(...encodeString(a));
    return [...leb128(2), ...encodeString(image), ...argsEnc, guestChoosesArgv ? 1 : 0];
}

/** Encode an `option<string>`: 0 = none, 1 = some + the string. */
function encodeOption(s: string | undefined): number[] {
    return s === undefined ? [0] : [1, ...encodeString(s)];
}

// ---- pairing: a key for one daemon, never a secret --------------------------
//
// An approval the person chose to remember is kept, at the daemon, for a KEY
// this page holds. The key is made here per daemon identity, non-extractable,
// and stored in IndexedDB — which the browser partitions by origin, so only this
// origin's JS can use it (and not even it can read it out). Each request then
// carries a fresh proof: a signature over the daemon's identity, this origin, the
// time and some random bytes. The daemon takes it once, within thirty seconds.
//
// It used to be a secret string the daemon returned and this client sent back in
// its first request to WHATEVER answered on the port; anything that heard it
// could say it again (`docs/agent-2026-11-13/loopback.md`, fault (b)). Now what
// is sent is useless to a listener: at another daemon it names the wrong
// identity, and here it works once, briefly, from this origin only.
//
// With no IndexedDB or no Ed25519 in WebCrypto (a Node client, an old browser)
// the helpers no-op, nothing is presented, and every grant is asked at the tray.

const PAIR_DB = "icanhaz";
const PAIR_STORE = "pairings";
/** Where the secret of the old scheme was kept: deleted on sight. */
const PAIR_LEGACY = "secret";
/** The identity of the daemon the last proof was made for. */
const PAIR_LAST = "last";
/** The domain the daemon checks the signature under (`PAIRING_DOMAIN`). */
const PAIR_DOMAIN = TE.encode("icanhaz-pairing-proof-v1");

function idbOpen(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
        const req = indexedDB.open(PAIR_DB, 1);
        req.onupgradeneeded = () => req.result.createObjectStore(PAIR_STORE);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
}

function idbGet<T>(db: IDBDatabase, key: string): Promise<T | undefined> {
    return new Promise((resolve) => {
        const r = db.transaction(PAIR_STORE).objectStore(PAIR_STORE).get(key);
        r.onsuccess = () => resolve((r.result as T | undefined) ?? undefined);
        r.onerror = () => resolve(undefined);
    });
}

function idbWrite(db: IDBDatabase, write: (store: IDBObjectStore) => void): Promise<void> {
    return new Promise((resolve) => {
        const tx = db.transaction(PAIR_STORE, "readwrite");
        write(tx.objectStore(PAIR_STORE));
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
    });
}

/** base64url without padding: how the daemon writes keys, and reads a proof. */
function b64url(bytes: Uint8Array): string {
    let s = "";
    for (const b of bytes) s += String.fromCharCode(b);
    return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * This page's key for the daemon `identity`: the stored one, or a new one.
 *
 * Made once. Two first requests at once (two sockets as a page loads, two tabs)
 * each find nothing stored and each make a key; whichever is written first is
 * the origin's key and the other is dropped, decided inside one read-write
 * transaction (which the browser runs one at a time per store, across tabs).
 * Otherwise the second write would win, and an approval remembered for the
 * first key would be for a key nobody holds.
 */
async function pairingKey(db: IDBDatabase, identity: string): Promise<CryptoKeyPair> {
    const slot = `key:${identity}`;
    const stored = await idbGet<CryptoKeyPair>(db, slot);
    if (stored) return stored;
    // Not extractable: script can sign with it and cannot read it out.
    const made = (await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"])) as CryptoKeyPair;
    let kept = made;
    await idbWrite(db, (store) => {
        const there = store.get(slot);
        there.onsuccess = () => {
            if (there.result) kept = there.result as CryptoKeyPair;
            else store.put(made, slot);
        };
    });
    return kept;
}

/**
 * The proof to present in `request`'s `pairing` field, or undefined when this
 * client keeps no key (see above). Made for the daemon that answers
 * `broker.identity()` on THIS transport, with the key kept for that identity
 * alone: a daemon this page has not met gets a key of its own, so nothing made
 * with one daemon is ever shown to another.
 *
 *     v1.<public key>.<ms since the epoch>.<nonce>.<signature>
 */
export async function pairingProof(t: Transport): Promise<string | undefined> {
    // Only a page's own socket carries an `Origin`, and the daemon reads a
    // proof nowhere else: a transport that carries wRPC for a native side (a
    // relay to the daemon's Unix socket) is spared the `identity()` call and
    // the stored key.
    if (!(t instanceof WebSocketTransport || t instanceof WebTransportTransport)) return undefined;
    if (typeof indexedDB === "undefined" || typeof crypto === "undefined" || !crypto.subtle) return undefined;
    const origin = (globalThis as { location?: { origin?: string } }).location?.origin;
    if (!origin) return undefined;
    try {
        const identity = readString(resultValue(await invoke(t, BROKER_INSTANCE, "identity", [])), 0)[0];
        // An Ed25519 key as the daemon writes one, or nothing is made for it.
        if (!/^[A-Za-z0-9_-]{43}$/.test(identity)) return undefined;
        const db = await idbOpen();
        const pair = await pairingKey(db, identity);
        await idbWrite(db, (store) => {
            store.delete(PAIR_LEGACY);
            store.put(identity, PAIR_LAST);
        });
        const at = Date.now();
        const nonce = crypto.getRandomValues(new Uint8Array(16));
        // Four fields of fixed width after the domain (as `pairing_proof` in the
        // daemon): the identity's text, SHA-256 of the origin, the time as eight
        // big-endian bytes, the nonce.
        const time = new Uint8Array(8);
        new DataView(time.buffer).setBigUint64(0, BigInt(at));
        const hashed = new Uint8Array(await crypto.subtle.digest("SHA-256", TE.encode(origin)));
        const message = new Uint8Array([...PAIR_DOMAIN, ...TE.encode(identity), ...hashed, ...time, ...nonce]);
        const signature = new Uint8Array(await crypto.subtle.sign("Ed25519", pair.privateKey, message));
        const key = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
        return `v1.${b64url(key)}.${at}.${b64url(nonce)}.${b64url(signature)}`;
    } catch {
        // No Ed25519 here, storage refused, the daemon gone: present nothing.
        return undefined;
    }
}

/**
 * The public key this origin presents to the daemon it last asked, or undefined
 * (no request yet, or a client that keeps no key). Not a secret: it is what the
 * daemon records, and saying it proves nothing.
 */
export async function getPairing(): Promise<string | undefined> {
    if (typeof indexedDB === "undefined") return undefined;
    try {
        const db = await idbOpen();
        const identity = await idbGet<string>(db, PAIR_LAST);
        const pair = identity ? await idbGet<CryptoKeyPair>(db, `key:${identity}`) : undefined;
        return pair ? b64url(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))) : undefined;
    } catch {
        return undefined;
    }
}

/**
 * Forget every pairing key of this origin (testing / "unpair this site"): the
 * daemon then has approvals remembered for keys nobody holds, and asks again.
 */
export async function clearPairing(): Promise<void> {
    if (typeof indexedDB === "undefined") return;
    try {
        const db = await idbOpen();
        await idbWrite(db, (store) => store.clear());
    } catch {
        /* ignore */
    }
}

interface GrantReply { token: string; pairing?: string }

/** Decode `result<grant, denied>` where `grant = { token, pairing: option<string> }`. */
function decodeGrantRecord(resp: Uint8Array): Result<GrantReply> {
    const rv = resultValue(resp); // [disc][payload]
    if (rv[0] === 0) {
        const [token, o1] = readString(rv, 1);
        let pairing: string | undefined;
        if (rv[o1] === 1) pairing = readString(rv, o1 + 1)[0]; // option<string> = some
        return { ok: { token, pairing } };
    }
    const disc = rv[1] ?? 0;
    if (disc === 3) {
        const [s] = readString(rv, 2); // unsupported(string)
        return { err: `unsupported: ${s}` };
    }
    const names = ["user-rejected", "not-authorized", "no-provider", "unsupported", "quota", "revoked"];
    return { err: names[disc] ?? `denied(${disc})` };
}

/** Request a grant, presenting this page's pairing proof (nothing is stored from the reply). */
async function requestGrant(t: Transport, want: number[], reason: string, label: string): Promise<string> {
    const params = [...want, ...encodeString(reason), ...encodeOption(await pairingProof(t))];
    const r = decodeGrantRecord(await invoke(t, BROKER_INSTANCE, "request", params));
    if ("err" in r) throw new Error(`${label} grant denied: ${r.err}`);
    return r.ok.token;
}

/** Request a consented `terminal` grant from the broker; throws if denied. */
export async function requestTerminalGrant(t: Transport, reason = "open a terminal"): Promise<string> {
    return requestGrant(t, encodeTerminalWant(false), reason, "terminal");
}

/** Request a consented `filesystem` grant from the broker; throws if denied. */
export async function requestFilesystemGrant(t: Transport, reason = "access files"): Promise<string> {
    return requestGrant(t, encodeFilesystemWant(), reason, "filesystem");
}

/**
 * Request a consented `process` grant pinning `image` + `args` (the exact command the
 * host will spawn — shown to the human at consent). `guestChoosesArgv` asks for the
 * right to pass *different* argv at spawn time; without it the pinned `args` are run
 * verbatim. Throws if denied.
 */
export async function requestProcessGrant(
    t: Transport,
    image: string,
    args: string[] = [],
    guestChoosesArgv = false,
    reason = `run ${[image, ...args].join(" ")}`,
): Promise<string> {
    return requestGrant(t, encodeProcessWant(image, args, guestChoosesArgv), reason, "process");
}

// ---- broker: audit view (who holds what) -----------------------------------

export interface Principal { kind: string; id: string; displayName?: string }
export interface GrantInfo { id: string; holder: Principal; summary: string }

function readPrincipal(b: Uint8Array, o: number): [Principal, number] {
    const [kindDisc, o1] = readLeb128(b, o); // principal-kind enum
    const [id, o2] = readString(b, o1);
    const [optDisc, o3] = readLeb128(b, o2); // option<string> display-name
    let displayName: string | undefined;
    let off = o3;
    if (optDisc === 1) {
        const [d, no] = readString(b, o3);
        displayName = d;
        off = no;
    }
    const kinds = ["web-origin", "installed-app", "peer"];
    return [{ kind: kinds[kindDisc] ?? `kind(${kindDisc})`, id, displayName }, off];
}

function readGrantInfo(b: Uint8Array, o: number): [GrantInfo, number] {
    const [id, o1] = readString(b, o);
    const [holder, o2] = readPrincipal(b, o1);
    const [summary, o3] = readString(b, o2);
    return [{ id, holder, summary }, o3];
}

/** `broker.granted()` — what the caller currently holds (the audit view). */
export async function brokerGranted(t: Transport): Promise<GrantInfo[]> {
    const rv = resultValue(await invoke(t, BROKER_INSTANCE, "granted", []));
    return readList(rv, 0, readGrantInfo)[0];
}

// ---- streaming ------------------------------------------------------------
//
// A streaming invocation multiplexes its streams over one persistent duplex as
// frames `[path_len][path…][data_len][data]` (all LEB128). The root is path []
// (params out, result back); each pending `stream<u8>` has the path of its place
// in the value, its data a sequence of `list<u8>` chunks, and ends with the
// empty frame that closes the path. A frame on a closed path is an error, which
// ends the call. Same framing over WebSocket and WebTransport: only the duplex
// differs. (A simple call is the degenerate case: the root alone.)

const NOTHING = new Uint8Array(0);

function tryLeb(b: Uint8Array, o: number): [number, number] | null {
    let res = 0;
    let shift = 0;
    let p = o;
    for (;;) {
        if (p >= b.length) return null; // incomplete
        const byte = b[p++]!;
        res |= (byte & 0x7f) << shift;
        if ((byte & 0x80) === 0) break;
        shift += 7;
    }
    return [res >>> 0, p];
}

/** Encode a frame: `[path_len][path…][data_len][data]`. */
function encodeFrame(path: number[], data: Uint8Array): Uint8Array {
    const head = [...leb128(path.length), ...path.flatMap(leb128), ...leb128(data.length)];
    const out = new Uint8Array(head.length + data.length);
    out.set(head);
    out.set(data, head.length);
    return out;
}

interface Frame {
    path: number[];
    data: Uint8Array;
}

/** Reassembles frames from a byte stream (WS/WT messages aren't frame-aligned). */
class FrameParser {
    private buf = new Uint8Array(0);

    push(bytes: Uint8Array): void {
        const next = new Uint8Array(this.buf.length + bytes.length);
        next.set(this.buf);
        next.set(bytes, this.buf.length);
        this.buf = next;
    }

    *frames(): Generator<Frame> {
        for (;;) {
            const frame = this.tryOne();
            if (!frame) return;
            yield frame;
        }
    }

    private tryOne(): Frame | null {
        let o = 0;
        const pl = tryLeb(this.buf, o);
        if (!pl) return null;
        o = pl[1];
        const path: number[] = [];
        for (let i = 0; i < pl[0]; i++) {
            const p = tryLeb(this.buf, o);
            if (!p) return null;
            path.push(p[0]);
            o = p[1];
        }
        const dl = tryLeb(this.buf, o);
        if (!dl) return null;
        o = dl[1];
        if (o + dl[0] > this.buf.length) return null; // data incomplete
        const data = this.buf.slice(o, o + dl[0]);
        this.buf = this.buf.slice(o + dl[0]);
        return { path, data };
    }
}

/** Parses a `stream<u8>`'s data: a sequence of `[chunk_len][chunk_bytes]`, cut
 *  anywhere by the frames that carry it. An empty chunk is an empty chunk; the
 *  end is the frame that closes the path. */
class StreamChunkParser {
    private buf: Uint8Array = NOTHING;

    push(bytes: Uint8Array): void {
        this.buf = this.buf.length ? concat(this.buf, bytes) : bytes;
    }

    *chunks(): Generator<Uint8Array> {
        for (;;) {
            const cl = tryLeb(this.buf, 0);
            if (!cl) return; // incomplete length
            const [n, off] = cl;
            if (off + n > this.buf.length) return; // chunk data incomplete
            const chunk = this.buf.slice(off, off + n);
            this.buf = this.buf.slice(off + n);
            if (n) yield chunk;
        }
    }
}

/** Encode a `stream<u8>` chunk: `[chunk_len LEB][bytes]`. */
function encodeChunk(bytes: Uint8Array): Uint8Array {
    return concat(new Uint8Array(leb128(bytes.length)), bytes);
}


/** WebTransport-backed duplex (one bidi stream for the whole session). */
class WtDuplex implements Duplex {
    private writer: WritableStreamDefaultWriter<Uint8Array>;
    private reader: ReadableStreamDefaultReader<Uint8Array>;
    private closeCb?: () => void;
    private closed = false;

    constructor(stream: WebTransportBidirectionalStream) {
        this.writer = stream.writable.getWriter();
        this.reader = stream.readable.getReader();
    }

    private fireClose(): void {
        if (this.closed) return;
        this.closed = true;
        this.closeCb?.();
    }

    write(bytes: Uint8Array): void {
        // A write that fails is told by the read side closing.
        this.writer.write(bytes).catch(() => {});
    }
    onBytes(cb: (b: Uint8Array) => void): void {
        const pump = async () => {
            try {
                for (;;) {
                    const { value, done } = await this.reader.read();
                    if (value) cb(new Uint8Array(value));
                    if (done) break;
                }
            } catch {
                /* ignore */
            }
            this.fireClose();
        };
        void pump();
    }
    onClose(cb: () => void): void {
        this.closeCb = cb;
        if (this.closed) cb();
    }
    closeWrite(): void {
        // Refused when already closed, or when the daemon is done reading.
        this.writer.close().catch(() => {});
    }
    close(): void {
        this.closeWrite();
        this.reader.cancel().catch(() => {});
    }
}

// ---- generic streaming call (for generated bindings) -----------------------
//
// One persistent duplex per call, with the frames routed to sub-channels. Sub-channel paths follow
// the value's *structural index* (verified against the wRPC server): an input
// `stream` param rides path [its param index]; an output stream in the result
// rides [0]; the root (path []) carries the result's non-stream
// parts (e.g. the `result<…>` discriminant + an error payload).

export interface StreamCall {
    /** Send a chunk to the input stream at `path`. */
    send(path: number, bytes: Uint8Array): void;
    /** End the input stream at `path`; what is sent there afterwards is dropped. */
    closeStream(path: number): void;
    /** Subscribe to the output stream at `path` (`null` chunk = end-of-stream). */
    onStream(path: number, cb: (chunk: Uint8Array | null) => void): void;
    /** The result's own value (`[disc][payload]`), once whole. */
    onResult(cb: (value: Uint8Array) => void): void;
    onClose(cb: () => void): void;
    close(): void;
}

export async function streamingCall(t: Transport, instance: string, func: string, mainParams: number[]): Promise<StreamCall> {
    const duplex = await t.openDuplex();
    const parser = new FrameParser();
    const subParsers = new Map<number, StreamChunkParser>();
    const subCbs = new Map<number, (c: Uint8Array | null) => void>();
    let resultCb: ((v: Uint8Array) => void) | undefined;
    let closeCb: (() => void) | undefined;
    // The root's data, until it is whole: when the root closes, or when a stream
    // the value carries begins (its value was then sent in full).
    let result: Uint8Array | null = NOTHING;
    const resultWhole = () => {
        if (!result) return;
        const value = result;
        result = null;
        resultCb?.(value);
    };

    duplex.onBytes((bytes) => {
        parser.push(bytes);
        for (const { path, data } of parser.frames()) {
            if (path.length === 0) {
                if (data.length === 0) resultWhole();
                else if (result) result = result.length ? concat(result, data) : data;
            } else if (path.length === 1) {
                resultWhole();
                const p = path[0]!;
                if (data.length === 0) {
                    subCbs.get(p)?.(null);
                    continue;
                }
                let sp = subParsers.get(p);
                if (!sp) {
                    sp = new StreamChunkParser();
                    subParsers.set(p, sp);
                }
                sp.push(data);
                for (const chunk of sp.chunks()) subCbs.get(p)?.(chunk);
            }
        }
    });
    duplex.onClose(() => closeCb?.());

    duplex.write(requestHead(instance, func, mainParams));

    // The input streams already ended: one more frame there would be an error
    // to the daemon, and end the call.
    const ended = new Set<number>();
    return {
        send(path, bytes) {
            if (ended.has(path) || bytes.length === 0) return;
            duplex.write(encodeFrame([path], encodeChunk(bytes)));
        },
        closeStream(path) {
            if (ended.has(path)) return;
            ended.add(path);
            duplex.write(encodeFrame([path], NOTHING));
        },
        onStream(path, cb) {
            subCbs.set(path, cb);
        },
        onResult(cb) {
            resultCb = cb;
        },
        onClose(cb) {
            closeCb = cb;
        },
        close() {
            duplex.closeWrite();
            duplex.close();
        },
    };
}
