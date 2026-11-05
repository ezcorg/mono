// SPDX-License-Identifier: AGPL-3.0-only
import { defineConfig } from 'vitest/config'
import { playwright } from '@vitest/browser-playwright'

// Storage is DOM-free, so most suites run in Node against in-memory and
// on-disk vaults. The browser implementations (OPFS, IndexedDB, the
// workers) run in Chromium: `*.browser.test.ts`; in Firefox through
// `vitest.firefox.config.ts`.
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
                optimizeDeps: { include: ['@noble/hashes/blake3', '@noble/hashes/utils'] },
                test: {
                    name: 'browser',
                    include: ['src/**/*.browser.test.ts'],
                    // One file at a time: every file's page shares the
                    // origin's broker, and the failover test needs to be the
                    // first to open a vault.
                    fileParallelism: false,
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
            },
        ],
    },
})
