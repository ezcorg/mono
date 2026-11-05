// SPDX-License-Identifier: AGPL-3.0-only
import { defineConfig } from 'vitest/config'

// The suites that run in Node, not the browser: the demo's dev-server
// routes: link-preview-server.ts, which uses Node's DNS, and the
// two-browser relay (ws-relay.ts), with the page's transport over it.
export default defineConfig({
    test: {
        environment: 'node',
        include: ['link-preview-server.test.ts', 'ws-relay.test.ts'],
    },
})
