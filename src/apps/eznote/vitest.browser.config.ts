// SPDX-License-Identifier: AGPL-3.0-only
// eznote's page laid out in Chromium (m8 D2, D4): the title row measured
// as the window draws it. `pnpm test` runs the node unit tests only; these
// run with `pnpm exec vitest run --config vitest.browser.config.ts`.
//
// The Playwright provider is the markdown editor's (eznote's own
// dependencies are not widened for a dev-only suite): resolved from its
// package, which has it.
import { defineConfig } from "vitest/config";
import solid from "vite-plugin-solid";
import { createRequire } from "node:module";
import path from "node:path";

const editor = path.resolve(import.meta.dirname, "../../typescript/markdown-editor");
const { playwright } = createRequire(path.join(editor, "package.json"))("@vitest/browser-playwright");

export default defineConfig({
  plugins: [solid()],
  // Everything pre-bundled up front (the app's own config leaves the
  // workspace packages out for their workers' URLs; nothing here starts a
  // worker): a dependency found mid-run reloaded the test page.
  optimizeDeps: {
    include: [
      "@joinezco/markdown-editor",
      "@joinezco/storage",
      "@joinezco/vault",
      "solid-js/web",
      // Found only when the code block's language server is reached.
      ...["@volar/language-server/browser", "@volar/language-service", "comlink", "typescript", "volar-service-typescript", "vscode-languageserver/browser"].map(
        (dep) => `@joinezco/markdown-editor > @joinezco/codeblock > ${dep}`,
      ),
    ],
  },
  resolve: {
    dedupe: ["@codemirror/state", "@codemirror/view", "@codemirror/language", "@lezer/common", "solid-js"],
  },
  test: {
    include: ["src/**/*.browser.{ts,tsx}"],
    browser: {
      enabled: true,
      provider: playwright(process.env.CHROMIUM_BIN ? { launchOptions: { executablePath: process.env.CHROMIUM_BIN } } : {}),
      headless: true,
      instances: [{ browser: "chromium", viewport: { width: 1280, height: 720 } }],
    },
    testTimeout: 60000,
  },
});
