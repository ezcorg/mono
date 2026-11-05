// SPDX-License-Identifier: AGPL-3.0-only
import { defineConfig } from "@hey-api/openapi-ts";

export default defineConfig({
  client: "@hey-api/client-fetch",
  input: "../witmproxy/api/generated/openapi.json",
  output: {
    path: "src/lib/api/generated",
    lint: false,
    format: false,
  },
});
