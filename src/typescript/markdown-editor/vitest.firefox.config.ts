// SPDX-License-Identifier: AGPL-3.0-only
// The browser suites in Firefox, for what differs between engines (the
// caret over a widget, focus inside `contenteditable="false"`, key
// bindings): `pnpm exec vitest run --config vitest.firefox.config.ts <file>`.
// `FIREFOX_BIN` names a Firefox to run instead of Playwright's download, as
// `CHROMIUM_BIN` does for the default config. The instance list is replaced,
// not merged: `mergeConfig` would concatenate the two browsers.
import { defineConfig } from 'vitest/config'
import { playwright } from '@vitest/browser-playwright'
import base from './vitest.config'

export default defineConfig({
    ...base,
    test: {
        ...base.test,
        browser: {
            ...base.test!.browser!,
            provider: playwright(process.env.FIREFOX_BIN ? { launchOptions: { executablePath: process.env.FIREFOX_BIN } } : {}),
            instances: [{ browser: 'firefox', viewport: { width: 1280, height: 720 } }],
        },
    },
})
