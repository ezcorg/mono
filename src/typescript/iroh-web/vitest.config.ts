// SPDX-License-Identifier: AGPL-3.0-only
import { defineConfig } from 'vitest/config'
import { playwright } from '@vitest/browser-playwright'

// Everything here needs a browser (a worker, the wasm, a relay over a
// WebSocket), so the one project is Chromium's. The relay tests reach n0's
// public relays over the network.
export default defineConfig({
    // Pre-bundled up front, so no test's first import has Vite re-optimize
    // and reload the page mid-run.
    optimizeDeps: { include: ['@noble/curves/ed25519', '@noble/hashes/utils', '@joinezco/storage > @noble/hashes/blake3'] },
    test: {
        include: ['src/**/*.browser.test.ts'],
        testTimeout: 90_000,
        browser: {
            enabled: true,
            // `CHROMIUM_BIN` names a Chromium to run instead of Playwright's own
            // download (a host whose libraries the download cannot load); unset, as
            // in CI, nothing changes.
            provider: playwright(process.env.CHROMIUM_BIN ? { launchOptions: { executablePath: process.env.CHROMIUM_BIN } } : {}),
            headless: true,
            instances: [{ browser: 'chromium' }],
        },
    },
})
