// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect } from "vitest";
import { connect } from "./wrpc";
import { add, all, get, remove } from "./generated/components";
import { WS } from "./test-ws";

// The component store: code by hash. A page sees the components shared with
// it and no others; it may add one, and remove none.

describe("component store over wRPC (browser → host)", () => {
    it("shows a page what is shared with it, and refuses it the rest", async () => {
        const t = await connect({ ws: WS });
        // What the daemon ships is private: not listed, and not found by
        // a page that knows its hash either.
        const listed = await all(t);
        const shipped = listed.filter((c) => c.exports.some((e) => e.startsWith("icanhaz:nocap/filesystem")));
        expect(shipped).toEqual([]);
        expect((await get(t, `sha256:${"11".repeat(32)}`)).tag).toBe("err");

        // Garbage is refused with a reason.
        const junk = await add(t, new TextEncoder().encode("not wasm"), undefined);
        expect(junk.tag).toBe("err");
        if (junk.tag === "err") expect(junk.val).toMatch(/not a WebAssembly component/);

        // A page cannot remove components, not even one it added.
        const wasm = new Uint8Array(await (await fetch("/fixtures/links.wasm")).arrayBuffer());
        const added = await add(t, wasm, undefined);
        if (added.tag !== "ok") throw new Error(added.val);
        const refused = await remove(t, added.val.hash);
        expect(refused).toEqual({ tag: "err", val: expect.stringMatching(/the operator's/) });
        t.close();
    });
});
