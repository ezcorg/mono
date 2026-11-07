// SPDX-License-Identifier: AGPL-3.0-only
/**
 * A share's auth log (RFC §3.2): signed records of who may do what, in
 * `.vault/auth/<id>.json` of the share's store.
 *
 * The first record kind is the **grant**: an issuer's signature over a
 * subject (a device key), a role, and optionally a path scope, a name and an
 * expiry. A link's holder issues themselves one on joining, signed by the
 * tier key their secret derives (§3.1); the share's metadata lists every
 * tier's public key, so any replica verifies the grant from the metadata
 * alone. A device holding an admin grant may issue grants too (the
 * per-person tier: a key named rather than a link handed out).
 *
 * Records form a hash chain: each names the head its issuer saw (`prev`),
 * and two on one `prev` are ordered by id, as versions are. Nothing reads
 * the chain's order yet; it is there for what comes next:
 *
 * TODO(live mode): a `revocation` record (`{kind: 'revocation', subject,
 * policy: 'keep' | 'drop', prev, issuer, signature}`) and judging a
 * version at its causal position (the auth head its author saw). Grants
 * today are judged at the time they are checked: a grant counts while it is
 * unexpired, and nothing can take it back but a new share.
 */
import { blake3 } from '@noble/hashes/blake3'
import { bytesToHex } from '@noble/hashes/utils'
import { joinPath, type VfsInterface } from '@joinezco/storage'
import { canonical, covers, decodeKey, encodeKey, verifySignature, publicIdOf, sign, ROLES, type Role } from './keys.js'

interface RecordBase {
    /** blake3 over the record without `id` and `signature`, canonical JSON. */
    id: string
    /** The auth head the issuer saw (null for the first). */
    prev: string | null
    /** The signing key, base64url: a tier key, or a device with an admin grant. */
    issuer: string
    /** Milliseconds since the epoch, as the issuer's clock had it. */
    time: number
    /** The issuer's Ed25519 signature over `id`, base64url. */
    signature: string
}

export interface GrantRecord extends RecordBase {
    kind: 'grant'
    /** The device key the grant is for. */
    subject: string
    role: Role
    /** A path glob the grant is limited to. TODO: scopes are not enforced
     *  yet, so a scoped grant is refused rather than read as unscoped. */
    scope?: string
    /** What to call the subject, as the issuer wrote it. */
    name?: string
    /** Milliseconds since the epoch after which it no longer counts. */
    expiry?: number
}

/**
 * A **coverage** record: the share's owner (its admin) extending what the
 * share covers by files of the owner's vault, each at the version it was
 * covered at (m5-share-coverage.md). Records are a union: coverage only
 * grows. A holder serves and takes what the metadata and the coverage
 * records it holds cover, and nothing else, so what it serves another
 * holder while the owner is offline is what the owner signed.
 */
export interface CoverageRecord extends RecordBase {
    kind: 'coverage'
    /** The share it extends (its id): signed, so a record of one share is
     *  never taken by another the same owner device administers. */
    share: string
    /** Each path covered, and the vault version it was covered at (its
     *  history before that is not offered; that version is admitted as the
     *  files the share was made of are). */
    files: Record<string, string>
}

/** A record of the auth log. Revocations join this union (see above). */
export type AuthRecord = GrantRecord | CoverageRecord

/** A path a coverage record may name: a vault path (no `.`/`..` or empty
 *  segment, not absolute, no backslash), no segment hidden. */
export function coverablePath(path: unknown): path is string {
    if (typeof path !== 'string' || !path || path.startsWith('/') || path.includes('\\')) return false
    return path.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..' && !segment.startsWith('.'))
}

/** What identifies a share's tiers: the metadata's list of public keys. */
export interface Tiers {
    tiers: Record<Role, string>
}

const encoder = new TextEncoder()

export function authRecordId(record: Omit<AuthRecord, 'id' | 'signature'>): string {
    const { id: _id, signature: _signature, ...body } = record as AuthRecord
    void _id
    void _signature
    return bytesToHex(blake3(encoder.encode(canonical(body))))
}

/** A coverage record signed by `seed` (an admin device's, or the admin
 *  tier's). */
export function makeCoverage(seed: Uint8Array, coverage: { share: string; files: Record<string, string>; prev: string | null; time: number }): CoverageRecord {
    const body = { kind: 'coverage' as const, share: coverage.share, prev: coverage.prev, issuer: publicIdOf(seed), files: coverage.files, time: coverage.time }
    const id = authRecordId(body as Omit<CoverageRecord, 'id' | 'signature'>)
    return { ...body, id, signature: encodeKey(sign(seed, encoder.encode(id))) }
}

/** A grant signed by `seed`, made without a log (a joiner presents one
 *  before it has the share's metadata). */
export function makeGrant(
    seed: Uint8Array,
    grant: { subject: string; role: Role; name?: string; expiry?: number; prev: string | null; time: number },
): GrantRecord {
    const body = {
        kind: 'grant' as const,
        prev: grant.prev,
        issuer: publicIdOf(seed),
        subject: grant.subject,
        role: grant.role,
        ...(grant.name !== undefined ? { name: grant.name } : {}),
        ...(grant.expiry !== undefined ? { expiry: grant.expiry } : {}),
        time: grant.time,
    }
    const id = authRecordId(body as Omit<GrantRecord, 'id' | 'signature'>)
    return { ...body, id, signature: encodeKey(sign(seed, encoder.encode(id))) }
}

export class AuthLog {
    private readonly records = new Map<string, AuthRecord>()
    private readonly listeners = new Set<(record: AuthRecord) => void>()
    private readonly dir: string
    private readonly now: () => number

    constructor(
        private readonly fs: VfsInterface,
        private readonly share: Tiers,
        options: { dir?: string; now?: () => number } = {},
    ) {
        this.dir = joinPath(options.dir ?? '.vault', 'auth')
        this.now = options.now ?? Date.now
    }

    /** Read the records in the store, keeping those that verify. */
    async load(): Promise<void> {
        const names = await this.fs.readDir(this.dir).catch(() => [])
        const found: AuthRecord[] = []
        for (const [name] of names) {
            if (!name.endsWith('.json')) continue
            const json = await this.fs.readFile(joinPath(this.dir, name)).catch(() => null)
            if (json) found.push(JSON.parse(json) as AuthRecord)
        }
        await this.addAll(found)
    }

    /** Every record that verified, by id. */
    all(): AuthRecord[] {
        return [...this.records.values()].sort((a, b) => (a.id < b.id ? -1 : 1))
    }

    has(id: string): boolean {
        return this.records.has(id)
    }

    /** The head a new record names: the grants no other record follows,
     *  the lowest id of them. Coverage records are left out of the chain
     *  (they name the grants' head, and nothing names them): a replica
     *  from before coverage refuses them, and a grant made after one would
     *  otherwise follow a record it never takes, and never verify there. */
    head(): string | null {
        const grants = this.all().filter((r) => r.kind === 'grant')
        const followed = new Set(grants.map((r) => r.prev))
        const heads = grants.filter((r) => !followed.has(r.id))
        return heads[0]?.id ?? null
    }

    /** The highest role `subject` holds by an unexpired grant now. */
    roleOf(subject: string): Role | null {
        let best: Role | null = null
        const now = this.now()
        for (const record of this.records.values()) {
            if (record.kind !== 'grant' || record.subject !== subject) continue
            if (record.expiry !== undefined && now > record.expiry) continue
            if (!best || covers(record.role, best)) best = record.role
        }
        return best
    }

    /** Every path the coverage records name, with the version each was
     *  covered at (the earliest record's, if two name one path). */
    covered(): Map<string, string> {
        const out = new Map<string, string>()
        for (const record of this.all()) {
            if (record.kind !== 'coverage') continue
            for (const [path, version] of Object.entries(record.files)) if (!out.has(path)) out.set(path, version)
        }
        return out
    }

    /** Be told when a record is kept (a grant, or coverage that widens
     *  what the share replicates). */
    subscribe(listener: (record: AuthRecord) => void): () => void {
        this.listeners.add(listener)
        return () => this.listeners.delete(listener)
    }

    /** Extend the share by `files` (path → the vault version), signed by
     *  `seed` (this device's, holding an admin grant). */
    async cover(seed: Uint8Array, files: Record<string, string>): Promise<CoverageRecord> {
        const record = makeCoverage(seed, { share: this.share.tiers.admin, files, prev: this.head(), time: this.now() })
        const refused = await this.add(record)
        if (refused) throw new Error(`The coverage record does not verify: ${refused}`)
        return record
    }

    /** Why `record` does not verify, or null. */
    verify(record: AuthRecord): string | null {
        if (record.kind === 'coverage') {
            // Only the owner extends a share, and only by vault paths that
            // are not hidden: a record naming `../x` or `.vault/…` is no
            // record, whoever signed it.
            if (record.share !== this.share.tiers.admin) return 'a coverage record of another share'
            const files = record.files
            if (!files || typeof files !== 'object' || Array.isArray(files)) return 'a coverage record names no files'
            for (const [path, version] of Object.entries(files)) {
                if (!coverablePath(path)) return `a share never covers ${JSON.stringify(path)}`
                if (typeof version !== 'string') return `no version for ${path}`
            }
        } else if (record.kind !== 'grant') {
            return `unknown record kind ${String((record as { kind?: unknown }).kind)}`
        } else {
            if (!ROLES.includes(record.role)) return `unknown role ${String(record.role)}`
            if (record.scope !== undefined) return 'a scoped grant is not supported yet'
        }
        if (authRecordId(record) !== record.id) return 'its id does not match what it says'
        // The chain: a record names a head someone saw, which must be here
        // (it may arrive later; the record waits for it).
        if (record.prev !== null && !this.records.has(record.prev)) return 'it follows a record not here'
        const authority = this.authorityOf(record.issuer)
        if (!authority) return 'its issuer is neither a tier key nor an admin'
        if (record.kind === 'coverage') {
            if (authority !== 'admin') return `a ${authority} key cannot extend the share`
        } else if (!covers(authority, record.role)) return `a ${authority} key cannot grant ${record.role}`
        let signature: Uint8Array
        try {
            signature = decodeKey(record.signature)
        } catch {
            return 'its signature does not verify'
        }
        if (!verifySignature(record.issuer, encoder.encode(record.id), signature)) return 'its signature does not verify'
        return null
    }

    /** Verify and keep `record`; the reason when it does not verify. */
    async add(record: AuthRecord): Promise<string | null> {
        return (await this.addAll([record]))[0] ?? null
    }

    /** Verify and keep each of `records` (in any order: a grant by an admin
     *  device verifies once that device's own grant has); the reasons for
     *  those that never verify. */
    async addAll(records: AuthRecord[]): Promise<string[]> {
        let pending = records.filter((r) => !this.records.has(r.id))
        for (let progress = true; progress && pending.length; ) {
            progress = false
            const left: AuthRecord[] = []
            for (const record of pending) {
                if (this.verify(record)) {
                    left.push(record)
                    continue
                }
                this.records.set(record.id, record)
                await this.write(record)
                for (const listener of this.listeners) listener(record)
                progress = true
            }
            pending = left
        }
        return pending.map((r) => `${r.id.slice(0, 8)}: ${this.verify(r)}`)
    }

    /** Issue a grant signed by `seed` (a tier secret, or an admin device's). */
    async grant(seed: Uint8Array, grant: { subject: string; role: Role; name?: string; expiry?: number }): Promise<GrantRecord> {
        const record = makeGrant(seed, { ...grant, prev: this.head(), time: this.now() })
        const refused = await this.add(record)
        if (refused) throw new Error(`The grant does not verify: ${refused}`)
        return record
    }

    /** The role a key may grant up to: its tier's, or admin for a device
     *  an unexpired admin grant names. */
    private authorityOf(issuer: string): Role | null {
        for (const role of [...ROLES].reverse()) if (this.share.tiers[role] === issuer) return role
        return this.roleOf(issuer) === 'admin' ? 'admin' : null
    }

    /** Keep `record` in the store without verifying it here: for a joiner's
     *  own grant, made before the metadata arrived; it is verified when the
     *  log loads. */
    async keep(record: AuthRecord): Promise<void> {
        await this.write(record)
    }

    private async write(record: AuthRecord): Promise<void> {
        if (!(await this.fs.exists(this.dir))) await this.fs.mkdir(this.dir, { recursive: true })
        await this.fs.writeFile(joinPath(this.dir, `${record.id}.json`), JSON.stringify(record))
    }
}
