// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The few members of `@joinezco/iroh-web` the demo uses (`iroh.ts`), so the
 * editor's typecheck reads no types from that package's `dist/` (built only
 * with a Rust toolchain). `tsconfig.app.json`'s `paths` points the module
 * here; Vite still loads the real package. Kept in step with
 * `src/typescript/iroh-web/src/{transport,device}.ts` by hand.
 */
import type { Transport } from '@joinezco/storage'

export interface IrohTransportOptions {
    secret?: Uint8Array
    relay?: string
    publish?: boolean
    onlineTimeout?: number
    connectTimeout?: number
}

export interface IrohTransport extends Transport {
    readonly secret: Uint8Array
    readonly onlineMs: number
    close(): Promise<void>
}

export interface DeviceTransport extends Transport {
    readonly iroh: IrohTransport
    learn(address: string): void
    close(): Promise<void>
}

export function irohTransport(options?: IrohTransportOptions): Promise<IrohTransport>
export function deviceTransport(iroh: IrohTransport): DeviceTransport
