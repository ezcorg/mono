// SPDX-License-Identifier: AGPL-3.0-only
/**
 * zod (through `@joinezco/config`) compiles its object parsers with
 * `new Function` unless told not to, and probes for it at start: under
 * eznote's CSP (no `eval`, tauri.conf.json) the probe throws, is caught,
 * and still reports a `script-src` violation. zod reads its global config
 * from `globalThis.__zod_globalConfig`, created by its first module to
 * run; set before then, `jitless` skips the probe and the compiled path.
 * Imported first by index.tsx, so it runs before any module that loads zod.
 */
(globalThis as { __zod_globalConfig?: { jitless?: boolean } }).__zod_globalConfig ??= { jitless: true };
