// SPDX-License-Identifier: AGPL-3.0-only
// The window's DOM tests (`pnpm test`, in `src/scripts/check-tray.sh`): jsdom,
// with Tauri's `invoke` mocked in each test.
import { defineConfig } from "vitest/config";
import solid from "vite-plugin-solid";

export default defineConfig({
  plugins: [solid()],
  resolve: { conditions: ["development", "browser"] },
  test: { environment: "jsdom", include: ["src/**/*.test.tsx"] },
});
