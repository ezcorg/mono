// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The keys a share is made of (RFC §3.1, §3.2).
 *
 * A share is named by an Ed25519 key: its public half is the share's id,
 * its secret the admin secret. Below it, each tier's secret is derived from
 * the one above by hashing it with the tier's label, and is the seed of a
 * key of its own:
 *
 *     admin seed (random)        public half = the share id
 *       │ blake3(seed ‖ "ezco/share/contribute")
 *       ▼
 *     contribute seed ── its key: may write notes
 *       │ blake3(seed ‖ "ezco/share/comment")
 *       ▼
 *     comment seed ───── its key: may write comment files
 *       │ blake3(seed ‖ "ezco/share/read")
 *       ▼
 *     read seed ──────── its key: may receive
 *
 * So whoever holds one secret derives every one below it, and nobody
 * derives one above (that would invert blake3). The public half of every
 * tier is listed in the share's signed metadata, so any replica can check
 * a grant a tier key signed without holding any secret.
 *
 * A device key is the writer's: it signs the versions (it is the version
 * log's `Signer`), and a grant names it. In a browser it would be the iroh
 * endpoint's key (§2.3, "Identity"); here it is any Ed25519 seed.
 *
 * Ed25519 is `@noble/curves` (audited, synchronous, and on the same
 * `@noble/hashes` the storage package already uses for blake3, so nothing
 * is duplicated); `@noble/ed25519` was weighed, but it needs SHA-512 wired
 * in by a global setter or runs asynchronously over WebCrypto.
 */
import { ed25519 } from '@noble/curves/ed25519'
import { blake3 } from '@noble/hashes/blake3'
import { joinPath, type Signer, type Verifier, type VfsInterface } from '@joinezco/storage'

/** What a key may do in a share, lowest first. */
export type Role = 'read' | 'comment' | 'contribute' | 'admin'
export const ROLES: readonly Role[] = ['read', 'comment', 'contribute', 'admin']

/** Whether `role` includes `needed`. */
export function covers(role: Role | null | undefined, needed: Role): boolean {
    return !!role && ROLES.indexOf(role) >= ROLES.indexOf(needed)
}

/** The tier below each, and the label its secret is derived with. */
const BELOW: Record<Role, { role: Role; label: string } | null> = {
    admin: { role: 'contribute', label: 'ezco/share/contribute' },
    contribute: { role: 'comment', label: 'ezco/share/comment' },
    comment: { role: 'read', label: 'ezco/share/read' },
    read: null,
}

const encoder = new TextEncoder()

/** Every tier's secret from the one held at `role`: it, and those below. */
export function deriveSecrets(role: Role, seed: Uint8Array): Partial<Record<Role, Uint8Array>> {
    const out: Partial<Record<Role, Uint8Array>> = { [role]: seed }
    let at: Role = role
    let secret = seed
    for (let next = BELOW[at]; next; next = BELOW[at]) {
        const label = encoder.encode(next.label)
        const joined = new Uint8Array(secret.length + label.length)
        joined.set(secret)
        joined.set(label, secret.length)
        secret = blake3(joined)
        at = next.role
        out[at] = secret
    }
    return out
}

/** A seed's public key, as ids are written. */
export function publicIdOf(seed: Uint8Array): string {
    return encodeKey(ed25519.getPublicKey(seed))
}

/** A new random seed. */
export function randomSeed(): Uint8Array {
    return crypto.getRandomValues(new Uint8Array(32))
}

export function sign(seed: Uint8Array, bytes: Uint8Array): Uint8Array {
    return ed25519.sign(bytes, seed)
}

/** Whether `signature` is `id`'s (a key written as `encodeKey`) over `bytes`. */
export function verifySignature(id: string, bytes: Uint8Array, signature: Uint8Array): boolean {
    try {
        return ed25519.verify(signature, bytes, decodeKey(id))
    } catch {
        return false
    }
}

/** Checks Ed25519 signatures by keys written as ids: the version log's
 *  `Verifier` for a share. */
export const ed25519Verifier: Verifier = { verify: verifySignature }

/** A device's key: it signs versions and grants name it. */
export interface DeviceKey {
    /** The public key, base64url: the signer id, and a grant's subject. */
    readonly id: string
    readonly seed: Uint8Array
    readonly signer: Signer
}

export function deviceKey(seed: Uint8Array = randomSeed()): DeviceKey {
    const id = publicIdOf(seed)
    return { id, seed, signer: { id, sign: async (bytes) => sign(seed, bytes) } }
}

// ── Keeping secrets ──────────────────────────────────────────────────────────

/**
 * Where a host keeps secrets (a share's admin secret): the platform's key
 * store where there is one (the OS keychain in eznote, a non-extractable
 * store in a browser). `fileKeyStore` is the fallback, and what tests use.
 */
export interface KeyStore {
    get(name: string): Promise<Uint8Array | null>
    set(name: string, secret: Uint8Array): Promise<void>
    delete(name: string): Promise<void>
}

/**
 * Secrets as files, base64url, under `dir` (default `.vault/keys/`) of `fs`:
 * readable by anything that reads the store, so only the fallback. Storage's
 * `takeSnapshot` leaves `.vault/keys/` out, so a shipped snapshot never
 * carries one.
 */
export function fileKeyStore(fs: VfsInterface, dir = '.vault/keys'): KeyStore {
    const file = (name: string) => {
        if (!/^[A-Za-z0-9_.-]+$/.test(name)) throw new Error(`Not a key name: '${name}'`)
        return joinPath(dir, name)
    }
    return {
        async get(name) {
            const text = await fs.readFile(file(name)).catch(() => null)
            return text ? decodeKey(text.trim()) : null
        },
        async set(name, secret) {
            if (!(await fs.exists(dir))) await fs.mkdir(dir, { recursive: true })
            await fs.writeFile(file(name), encodeKey(secret))
        },
        async delete(name) {
            if (await fs.exists(file(name))) await fs.unlink(file(name))
        },
    }
}

// ── Encodings ────────────────────────────────────────────────────────────────

/** Bytes as unpadded base64url: keys and secrets in ids and links. */
export function encodeKey(bytes: Uint8Array): string {
    let binary = ''
    for (const byte of bytes) binary += String.fromCharCode(byte)
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function decodeKey(text: string): Uint8Array {
    const base64 = text.replace(/-/g, '+').replace(/_/g, '/')
    const binary = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4))
    const out = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
    return out
}

/** JSON with keys sorted and undefined members left out: the bytes a
 *  signature over a record covers, the same on every replica. */
export function canonical(value: unknown): string {
    if (value === null || typeof value !== 'object') return JSON.stringify(value)
    if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
    const entries = Object.entries(value as Record<string, unknown>)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`
}
