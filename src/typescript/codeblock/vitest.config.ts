// SPDX-License-Identifier: AGPL-3.0-only
import { defineConfig } from 'vitest/config';
import { playwright } from '@vitest/browser-playwright';
import { lazyDeps } from './optimize-deps';

export default defineConfig({
    test: {
        projects: [
            {
                // Pieces that need no browser (jsdom where they touch the DOM).
                test: {
                    name: 'unit',
                    include: ['src/**/*.test.ts'],
                    exclude: ['src/**/*.browser.test.ts', 'src/e2e/**'],
                },
            },
            {
                // The editor in Chromium: loading, saving, previews.
                optimizeDeps: {
                    // What the editor loads lazily, and the vault's own
                    // dependencies (a workspace link, served as source).
                    include: [...lazyDeps, 'lodash', 'path-browserify', 'comlink', '@joinezco/vault > minisearch', '@joinezco/vault > markdown-it'],
                },
                test: {
                    name: 'browser',
                    include: ['src/**/*.browser.test.ts'],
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
            {
                // The example page and fixtures in Chrome, over a dev server.
                test: {
                    name: 'e2e',
                    include: ['src/e2e/**/*.spec.ts'],
                    globalSetup: ['src/e2e/globalSetup.ts'],
                },
            },
        ],
    },
});
