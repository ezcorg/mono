// SPDX-License-Identifier: AGPL-3.0-only
/// <reference types="vite/client" />

/** Set by vitest.config.ts: whether the bake-off's measurements run (`BAKEOFF_MEASURE=1`). */
declare const __BAKEOFF_MEASURE__: boolean
/** Set by vitest.config.ts: whether the live mode's screenshots are taken (`A5_SHOTS=1`). */
declare const __A5_SHOTS__: boolean
/** The browser store the tests' vault is forced into (`STORAGE_BACKEND=opfs|indexeddb`
 *  when vitest starts; empty: the engine's default). vitest.config.ts. */
declare const __STORAGE_BACKEND__: string
