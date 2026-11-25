// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it } from "vitest";
import { brokerGranted, connect, requestTerminalGrant } from "./wrpc";
import { identity } from "./generated/broker";
import { IMPOSTOR } from "./test-ws";

// A page and the daemon it first met (host review 25, finding 2;
// `docs/agent-2026-11-13/loopback.md`, "The host's review", item 2).
//
// A page built on this package alone takes the daemon's identity from whatever
// answers on the port. So when something else holds that port (the tray is
// down, another account bound it), the page takes it for a new daemon and
// hands it its requests, and after them its writes. The fix that fits every
// page is `broker.attest(nonce)`, a signed answer checked against the identity
// first met at that address before anything else is sent: a function added to
// the broker's WIT, which every guest vendors, so it is designed and not
// landed. This file states the fault until it is.
//
// The "something else" here is a second real daemon (another identity) behind
// the same address: the global setup's relay, switched by its control port.

/** Who answers at the page's address from now on. */
const answers = (who: "daemon" | "impostor") => fetch(`${IMPOSTOR.control}/${who}`).then((r) => r.text());

describe("a page and the daemon it first met", () => {
    afterEach(async () => {
        await answers("daemon");
    });

    it("the stand-in: one address, answered by the daemon and then by another", async () => {
        expect(await answers("daemon")).toBe("daemon");
        const first = await connect({ ws: IMPOSTOR.ws });
        const met = await identity(first);
        first.close();
        expect(await answers("impostor")).toBe("impostor");
        const second = await connect({ ws: IMPOSTOR.ws });
        const other = await identity(second);
        second.close();
        expect(met).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(other).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(other, "the same address, another daemon").not.toBe(met);
    });

    // KNOWN FAILURE (`it.fails`: it passes while the fault is there). The page
    // does not check who answers, so it hands the other daemon its request.
    // The day `broker.attest` lands and the page refuses, this test's body
    // passes, `it.fails` turns red, and the mark comes off.
    // `docs/agent-2026-11-13/loopback.md`, "The host's review", item 2.
    it.fails("refuses an answerer that is not the daemon it first met, before it sends anything", async () => {
        await answers("daemon");
        const met = await connect({ ws: IMPOSTOR.ws });
        await requestTerminalGrant(met, "the page's first request, to its daemon");
        met.close();

        await answers("impostor");
        const again = await connect({ ws: IMPOSTOR.ws });
        let refused: unknown;
        try {
            await requestTerminalGrant(again, "a request no other daemon must see");
        } catch (e) {
            refused = e;
        }
        again.close();
        expect(refused, "the page handed its request to a daemon it had not met").toBeInstanceOf(Error);

        // And before sending: the other daemon (a real one here, which
        // approves everything) was asked nothing, so it holds nothing for
        // this page.
        const direct = await connect({ ws: IMPOSTOR.behind });
        const held = (await brokerGranted(direct)).filter((g) => g.holder.id === location.origin);
        direct.close();
        expect(held, "the request reached the other daemon").toEqual([]);
    });
});
