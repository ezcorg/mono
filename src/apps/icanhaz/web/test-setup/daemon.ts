// SPDX-License-Identifier: AGPL-3.0-only
// Vitest globalSetup: build + launch the icanhaz daemon on a FREE port, and hand its
// WebSocket URL to the tests via `provide` / `inject`. This makes the browser suite
// self-contained and — crucially — immune to a running `icanhaz` app already holding
// the default 7777 (which previously made every test hit the app's *strict* daemon and
// fail). Each run gets its own ephemeral daemon + throwaway jail, torn down after.

import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createConnection, createServer } from "node:net";
import { createServer as createHttpServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { GlobalSetupContext } from "vitest/node";

const HERE = dirname(fileURLToPath(import.meta.url)); // …/icanhaz/web/test-setup
const REPO_ROOT = join(HERE, "..", "..", "..", "..", ".."); // → mono repo root
const CARGO_BIN = join(homedir(), ".cargo", "bin");
const PATH_WITH_CARGO = `${CARGO_BIN}:${process.env.PATH ?? ""}`;

/** An OS-assigned free TCP port on loopback. */
function freePort(): Promise<number> {
    return new Promise((resolve, reject) => {
        const srv = createServer();
        srv.once("error", reject);
        srv.listen(0, "127.0.0.1", () => {
            const port = (srv.address() as { port: number }).port;
            srv.close(() => resolve(port));
        });
    });
}

/** Resolve once something is accepting connections on `port`, or throw after `ms`. */
async function waitForPort(port: number, ms = 30000): Promise<void> {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
        const up = await new Promise<boolean>((res) => {
            const s = createConnection({ port, host: "127.0.0.1" });
            s.once("connect", () => { s.destroy(); res(true); });
            s.once("error", () => res(false));
        });
        if (up) return;
        await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`icanhaz daemon never bound 127.0.0.1:${port}`);
}

export default async function setup({ provide }: GlobalSetupContext) {
    // Build first (fast when cached) so tests always run against current daemon code.
    const build = spawnSync("cargo", ["build", "--bin", "icanhazd", "--bin", "icanhaz"], {
        cwd: REPO_ROOT,
        env: { ...process.env, PATH: PATH_WITH_CARGO },
        stdio: "inherit",
    });
    if (build.status !== 0) throw new Error("failed to build icanhazd for tests");

    // Ask cargo where it put the binary: a machine-local `[build] target-dir`
    // (or CARGO_TARGET_DIR) moves it out of `<repo>/target`.
    const meta = spawnSync("cargo", ["metadata", "--format-version", "1", "--no-deps"], {
        cwd: REPO_ROOT,
        env: { ...process.env, PATH: PATH_WITH_CARGO },
        encoding: "utf8",
    });
    const targetDir: string =
        meta.status === 0 ? JSON.parse(meta.stdout).target_directory : join(REPO_ROOT, "target");

    const wsPort = await freePort();
    const wtPort = await freePort();
    const wsUrl = `ws://127.0.0.1:${wsPort}`;

    const jail = mkdtempSync(join(tmpdir(), "ic-test-"));
    let daemon: ChildProcess | undefined = spawn(join(targetDir, "debug", "icanhazd"), [], {
        env: {
            ...process.env,
            PATH: PATH_WITH_CARGO, // the process capability spawns rust-analyzer from PATH
            ICANHAZ_WS_BIND: `127.0.0.1:${wsPort}`,
            ICANHAZ_WT_BIND: `127.0.0.1:${wtPort}`,
            ICANHAZ_ROOT: join(jail, "root"),
            ICANHAZ_PAIRINGS: join(jail, "pairings.json"),
            ICANHAZ_HOSTS: join(jail, "hosts.json"),
            ICANHAZ_CONSENT: "auto",
            // The durable store lives in the jail with a fixed key, so a test run
            // never touches the real ~/.icanhaz or the keychain.
            ICANHAZ_DB: join(jail, "icanhaz.db"),
            ICANHAZ_DB_KEY: "test",
            // A loopback inference provider, so the inference capability can be
            // exercised end to end without any API key.
            ICANHAZ_ECHO: "1",
            // No iroh endpoint: with auto consent, the peer path would otherwise
            // listen on every interface. The host suite covers iroh in-process.
            ICANHAZ_IROH: "0",
        },
        stdio: "inherit",
    });
    daemon.on("exit", (code) => {
        if (code) console.error(`[icanhaz test daemon] exited early with code ${code}`);
        daemon = undefined;
    });

    try {
        await waitForPort(wsPort);
    } catch (e) {
        daemon?.kill("SIGKILL");
        throw e;
    }

    provide("icanhazWs", wsUrl);
    // The web package's directory on the host, for tests that hand the daemon
    // a host path (rust-analyzer's workspace).
    provide("icanhazWebDir", join(HERE, ".."));
    console.log(`[icanhaz test daemon] serving ${wsUrl} (jail ${jail})`);

    // A second, distinct daemon: the publisher. It serves its own registry with
    // the links example published, and the test daemon is given a credential
    // for it, so a page can name the component by hash and source and have
    // the test daemon fetch it (the realistic path for a novel capability).
    const pubWs = await freePort();
    const pubWt = await freePort();
    const pubRegistry = await freePort();
    const pubState = mkdtempSync(join(tmpdir(), "ic-publisher-"));
    let publisher: ChildProcess | undefined = spawn(join(targetDir, "debug", "icanhazd"), [], {
        env: {
            ...process.env,
            PATH: PATH_WITH_CARGO,
            ICANHAZ_WS_BIND: `127.0.0.1:${pubWs}`,
            ICANHAZ_WT_BIND: `127.0.0.1:${pubWt}`,
            ICANHAZ_REGISTRY_BIND: `127.0.0.1:${pubRegistry}`,
            ICANHAZ_ROOT: join(pubState, "root"),
            ICANHAZ_PAIRINGS: join(pubState, "pairings.json"),
            ICANHAZ_HOSTS: join(pubState, "hosts.json"),
            ICANHAZ_CONSENT: "auto",
            ICANHAZ_DB: join(pubState, "icanhaz.db"),
            ICANHAZ_DB_KEY: "test",
            ICANHAZ_IROH: "0",
        },
        stdio: "inherit",
    });
    publisher.on("exit", (code) => {
        if (code) console.error(`[icanhaz publisher] exited early with code ${code}`);
        publisher = undefined;
    });
    await waitForPort(pubWs);
    const cli = (args: string[], daemonWs: string): string => {
        const run = spawnSync(join(targetDir, "debug", "icanhaz"), ["capability", ...args, "--daemon", daemonWs], {
            env: { ...process.env, PATH: PATH_WITH_CARGO },
            encoding: "utf8",
        });
        if (run.status !== 0) throw new Error(`icanhaz capability ${args[0]} failed: ${run.stderr}`);
        return run.stdout.trim();
    };
    const publisherWs = `ws://127.0.0.1:${pubWs}`;
    cli(["configure", "registry", "default", "username=publisher", "password:secret=pw"], publisherWs);
    const linksHash = cli(["add", join(HERE, "..", "..", "host", "fixtures", "links.wasm")], publisherWs);
    // Sharing and publishing are the operator's (access round 3): over the
    // publisher's own socket, not its TCP port, where the command line is "a
    // local program". Its registry serves only what is shared.
    const pubSocket = `unix:${join(pubState, "icanhazd.sock")}`;
    cli(["visibility", linksHash, "shared"], pubSocket);
    cli(["publish", linksHash, "example/links:v1"], pubSocket);
    cli(["configure", "registries", `127.0.0.1:${pubRegistry}`, "username=publisher", "password:secret=pw"], wsUrl);
    const linksSource = `oci://127.0.0.1:${pubRegistry}/example/links:v1`;
    provide("icanhazLinks", { provider: linksHash, source: linksSource });

    // One address that is answered by the test daemon and then, when a test
    // says so, by another daemon (the publisher: another identity): what a
    // page meets when something else holds its daemon's port while the daemon
    // is down. A plain TCP relay, so the page's WebSocket (and its `Origin`)
    // reaches whichever is behind it; a control port switches it
    // (`/daemon`, `/impostor`). `src/daemon-identity.browser.test.ts`.
    let behind = wsPort;
    const relay = createServer((client) => {
        const upstream = createConnection({ port: behind, host: "127.0.0.1" });
        client.pipe(upstream);
        upstream.pipe(client);
        client.on("error", () => upstream.destroy());
        upstream.on("error", () => client.destroy());
    });
    const relayPort = await freePort();
    await new Promise<void>((resolve) => relay.listen(relayPort, "127.0.0.1", resolve));
    const control = createHttpServer((req, res) => {
        behind = req.url === "/impostor" ? pubWs : wsPort;
        res.setHeader("access-control-allow-origin", "*");
        res.end(req.url === "/impostor" ? "impostor" : "daemon");
    });
    const controlPort = await freePort();
    await new Promise<void>((resolve) => control.listen(controlPort, "127.0.0.1", resolve));
    provide("icanhazImpostor", {
        ws: `ws://127.0.0.1:${relayPort}`,
        control: `http://127.0.0.1:${controlPort}`,
        behind: publisherWs,
    });
    console.log(`[icanhaz publisher] serving ${publisherWs}, registry 127.0.0.1:${pubRegistry}: ${linksHash} as ${linksSource}`);

    return async () => {
        relay.close();
        control.close();
        daemon?.kill("SIGKILL");
        publisher?.kill("SIGKILL");
        try { rmSync(jail, { recursive: true, force: true }); } catch { /* best effort */ }
        try { rmSync(pubState, { recursive: true, force: true }); } catch { /* best effort */ }
    };
}
