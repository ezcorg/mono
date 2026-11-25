// SPDX-License-Identifier: AGPL-3.0-only
import { defineConfig } from 'vitest/config'

// The host against a real `icanhazd` (a built one: `target/debug/icanhazd`,
// which `src/scripts/check-icanhaz-sdk.sh` builds first), each case with a
// daemon of its own in a temporary data directory, the echo model, and
// the consent it is about. In Node: a daemon is started, revoked at and
// killed from here, which a browser cannot do. The page's `Origin` is set
// on the socket by hand (`test-setup/daemon.ts`).
export default defineConfig({
    test: {
        environment: 'node',
        include: ['src/**/*.daemon.test.ts'],
        testTimeout: 60_000,
        hookTimeout: 60_000,
        // One daemon per case, a PTY in some: not all at once.
        fileParallelism: false,
    },
})
