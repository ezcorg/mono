// SPDX-License-Identifier: AGPL-3.0-only
import { defineConfig } from 'vitest/config'

// The chooser and the daemon's host over fakes: no daemon, no browser.
// `vitest.daemon.config.ts` runs the same host against a real `icanhazd`.
export default defineConfig({
    test: {
        environment: 'node',
        include: ['src/**/*.test.ts'],
        exclude: ['src/**/*.daemon.test.ts'],
    },
})
