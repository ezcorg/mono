// SPDX-License-Identifier: AGPL-3.0-only
// The browser suites in Firefox: `pnpm exec vitest run --config vitest.firefox.config.ts`.
// The default config runs them in Chromium; this one only the browser
// project, with Firefox. `FIREFOX_BIN` names a Firefox to run instead of
// Playwright's download, as `CHROMIUM_BIN` does for the default config.
// Firefox's OPFS fsyncs several times per file: with the profile on a slow
// disk the OPFS cases take minutes (Playwright's profile is under `TMPDIR`).
import { defineConfig } from 'vitest/config'
import { playwright } from '@vitest/browser-playwright'
import base from './vitest.config'

const browserProject = (base.test!.projects as any[]).find((p) => p.test?.name === 'browser')

export default defineConfig({
    test: {
        projects: [
            {
                ...browserProject,
                test: {
                    ...browserProject.test,
                    name: 'firefox',
                    testTimeout: 120_000,
                    browser: {
                        ...browserProject.test.browser,
                        provider: playwright(process.env.FIREFOX_BIN ? { launchOptions: { executablePath: process.env.FIREFOX_BIN } } : {}),
                        instances: [{ browser: 'firefox' }],
                    },
                },
            },
        ],
    },
})
