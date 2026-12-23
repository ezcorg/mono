// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect } from "vitest";
import { leb128, readLeb128, readLeb128Big, sleb128, readSleb128Big, readU8, readS8, encChar, readChar, canonicalInstance, invoke, resultValue, streamingCall, NoReply, type Duplex, type Transport } from "./wrpc";

// The primitive wire encodings, aligned with wrpc-core's `value.rs` (the
// reference codec). These cover the cases the old reverse-engineered codec got
// wrong; none need a daemon.
describe("wRPC primitive codec", () => {
    it("u64 LEB128 round-trips past 2^53 (the old 32-bit codec corrupted this)", () => {
        const v = (1n << 50n) + 12345n;
        const bytes = new Uint8Array(leb128(v));
        expect(readLeb128Big(bytes, 0)[0]).toBe(v);
    });

    it("signed LEB128 round-trips a large negative s64", () => {
        const v = -(1n << 40n) - 7n;
        const bytes = new Uint8Array(sleb128(v));
        expect(readSleb128Big(bytes, 0)[0]).toBe(v);
    });

    it("u8/s8 ≥ 128 is a single raw byte, not multi-byte LEB128", () => {
        expect(readU8(new Uint8Array([200]), 0)).toEqual([200, 1]);
        expect(readS8(new Uint8Array([200]), 0)).toEqual([-56, 1]); // 200 − 256
    });

    it("char is raw UTF-8 (multi-byte scalars survive)", () => {
        const bytes = new Uint8Array(encChar("€")); // U+20AC → 3 UTF-8 bytes
        expect(bytes.length).toBe(3);
        expect(readChar(bytes, 0)).toEqual(["€", 3]);
    });

    it("small unsigned values keep the canonical 1-byte form", () => {
        expect(leb128(5)).toEqual([5]);
        expect(readLeb128(new Uint8Array([5]), 0)).toEqual([5, 1]);
    });
});

// The framing (`src/rust/wrpc/SPEC.md`), against bytes written out by hand.
describe("wRPC framing", () => {
    /** A transport that keeps what is written and answers with what it is given. */
    function taped(reply: number[] = []) {
        const written: number[][] = [];
        let feed: (b: Uint8Array) => void = () => {};
        const duplex: Duplex = {
            write: (b) => void written.push([...b]),
            onBytes: (cb) => { feed = cb; },
            onClose: () => {},
            closeWrite: () => {},
            close: () => {},
        };
        const transport: Transport = {
            kind: "websocket",
            exchange: async (frame) => { written.push([...frame]); return new Uint8Array(reply); },
            openDuplex: async () => duplex,
            close: () => {},
        };
        return { transport, written, feed: (b: number[]) => feed(new Uint8Array(b)) };
    }
    // version, "a:b/c@0.1" and "f"
    const head = [1, 9, 0x61, 0x3a, 0x62, 0x2f, 0x63, 0x40, 0x30, 0x2e, 0x31, 1, 0x66];

    it("names an interface by its version's compatible part", () => {
        for (const [name, wire] of [
            ["a:b/c@0.1.0", "a:b/c@0.1"], ["a:b/c@1.2.3", "a:b/c@1"], ["a:b/c@0.0.4", "a:b/c@0.0.4"],
            ["a:b/c@1.2.3+x", "a:b/c@1"], ["a:b/c@0.1.0-rc.1", "a:b/c@0.1.0-rc.1"],
            ["a:b/c", "a:b/c"], ["a:b/c@0.1", "a:b/c@0.1"], ["a:b/c@01.2.3", "a:b/c@01.2.3"],
        ]) expect(canonicalInstance(name!)).toBe(wire);
    });

    it("sends the parameters on the root and closes it", async () => {
        const t = taped();
        await invoke(t.transport, "a:b/c@0.1.0", "f", [7, 8]);
        await invoke(t.transport, "a:b/c@0.1.0", "f", []);
        expect(t.written).toEqual([[...head, 0, 2, 7, 8, 0, 0], [...head, 0, 0]]);
    });

    it("reads a reply whole, and takes one cut short for none", () => {
        expect([...resultValue(new Uint8Array([0, 1, 5, 0, 2, 6, 7, 0, 0]))]).toEqual([5, 6, 7]);
        expect([...resultValue(new Uint8Array([0, 0]))]).toEqual([]);
        for (const cut of [[], [0], [0, 2, 5], [0, 1, 5]]) {
            expect(() => resultValue(new Uint8Array(cut))).toThrow(NoReply);
        }
        expect(() => resultValue(new Uint8Array([1, 0, 1, 5, 0, 0]))).toThrow(/stream/);
    });

    it("routes streams by path, and never writes on one it closed", async () => {
        const t = taped();
        const call = await streamingCall(t.transport, "a:b/c@0.1.0", "f", [0]);
        const seen: unknown[] = [];
        call.onResult((v) => seen.push(["result", ...v]));
        call.onStream(0, (c) => seen.push(c && [...c]));
        call.send(2, new Uint8Array([9]));
        call.closeStream(2);
        call.closeStream(2);
        call.send(2, new Uint8Array([9]));
        expect(t.written).toEqual([[...head, 0, 1, 0, 0, 0], [1, 2, 2, 1, 9], [1, 2, 0]]);
        // A chunk cut between two frames, an empty chunk, then the end; the
        // bytes arrive one at a time.
        for (const b of [0, 2, 0, 0, 0, 0, 1, 0, 2, 2, 5, 1, 0, 2, 6, 0, 1, 0, 0]) t.feed([b]);
        expect(seen).toEqual([["result", 0, 0], [5, 6], null]);
    });
});
