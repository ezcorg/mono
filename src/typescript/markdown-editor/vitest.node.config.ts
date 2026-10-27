import { defineConfig } from 'vitest/config'

// The suites that run in Node, not the browser: the demo's dev-server
// route (link-preview-server.ts), which uses Node's DNS.
export default defineConfig({
    test: {
        environment: 'node',
        include: ['link-preview-server.test.ts'],
    },
})
