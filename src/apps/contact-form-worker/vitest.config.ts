// SPDX-License-Identifier: AGPL-3.0-only
import { defineWorkersConfig } from "@cloudflare/vitest-pool-workers/config";

export default defineWorkersConfig({
    test: {
        globals: true,
        testTimeout: 10000,
        poolOptions: {
            workers: {
                wrangler: { configPath: './wrangler.toml' },
            },
        },
    },
});