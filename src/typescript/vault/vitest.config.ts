// SPDX-License-Identifier: AGPL-3.0-only
import { defineConfig } from 'vitest/config'
import { playwright } from '@vitest/browser-playwright'

// The vault is DOM-free: every suite runs in Node, against in-memory vaults
// and the fixture vault on disk. `*.browser.test.ts` holds the vault over
// the browser's stores (the OPFS and IndexedDB, through storage's workers),
// in Chromium; `vitest.firefox.config.ts` runs it in Firefox.
export default defineConfig({
    test: {
        projects: [
            {
                test: {
                    name: 'node',
                    environment: 'node',
                    include: ['src/**/*.test.ts'],
                    exclude: ['src/**/*.browser.test.ts'],
                },
            },
            {
                // Pre-bundled up front, so no test's first import has Vite
                // re-optimize and reload the page mid-run.
                optimizeDeps: { include: ['@noble/hashes/blake3', '@noble/hashes/utils', '@noble/curves/ed25519', 'markdown-it', 'minisearch'] },
                test: {
                    name: 'browser',
                    include: ['src/**/*.browser.test.ts'],
                    testTimeout: 60_000,
                    browser: {
                        enabled: true,
                        // `CHROMIUM_BIN` names a Chromium to run instead of Playwright's own
                        // download; unset, as in CI, nothing changes.
                        provider: playwright(process.env.CHROMIUM_BIN ? { launchOptions: { executablePath: process.env.CHROMIUM_BIN } } : {}),
                        headless: true,
                        instances: [{ browser: 'chromium' }],
                    },
                },
            },
        ],
    },
})
