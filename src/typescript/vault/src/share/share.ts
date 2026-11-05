// SPDX-License-Identifier: AGPL-3.0-only
/**
 * A share (RFC §3.1): a snapshot of chosen files, forked out of a vault into
 * a store of its own, with a link. Not the vault: nothing of the vault
 * outside the share is reachable through it.
 *
 * ## The store
 *
 * Any `VfsInterface` (`memoryVfs()` in tests, `browserVfs('share-<id>')` or a
 * folder under the vault's state in a host):
 *
 *     notes/plan.md, …               the shared files, at their vault paths
 *     .vault/versions/, objects/     the share's own version log
 *     .vault/share.json              the signed metadata
 *     .vault/auth/<id>.json          the auth log: grants (./auth.ts)
 *
 * The vault keeps what it shared in `.vault/shares/<id>.json` (the
 * metadata), and the admin secret, from which every link is made, in a
 * `KeyStore` (the host's, else `.vault/keys/`, which snapshots leave out).
 *
 * ## Who may write
 *
 * The share's log is a `VersionLog` whose `admit` is the share's policy:
 * a version must be signed by a device key holding an unexpired grant whose
 * role covers the path (`contribute` for anything, `comment` for comment
 * files under `comments/`, `read` for nothing), at the path it was written
 * and the path it lands in, or be one the metadata lists (the files as they
 * were taken from the vault). It applies to this replica's own writes too,
 * so a read link's holder is refused at home before any peer refuses them,
 * and to every version a replica sends, so what a non-compliant peer
 * forwards is refused everywhere, and, never applied, never forwarded.
 *
 * ## Replication
 *
 * `replicateShare` is storage's `replicate` over any transport, on the
 * share's channel and scoped to the share's paths, with the auth records
 * exchanged first on each connection (more request kinds on the same port),
 * so a version's grant is known before the version arrives. Nothing is
 * served to a connection until it has presented a grant for the key at its
 * other end: holding a link is what lets anyone read. `followShare` mirrors the vault's copies of the shared
 * files through the same replication over an in-page port; `importShare` is
 * a recipient's one-way copy into their vault.
 */
import {
    VersionLog,
    isHidden,
    normalizePath,
    memoryNetwork,
    peer,
    replicate,
    serveSync,
    type FileVersion,
    type Peer,
    type PullReport,
    type ReplicateOptions,
    type Replication,
    type SyncOptions,
    type Transport,
    type VfsInterface,
} from '@joinezco/storage'
import type { Vault } from '../vault.js'
import { parseNote } from '../parse.js'
import { isNote } from '../note.js'
import { syntaxOf } from '../links/graph.js'
import { AuthLog, makeGrant, type AuthRecord } from './auth.js'
import {
    canonical,
    covers,
    decodeKey,
    deriveSecrets,
    ed25519Verifier,
    encodeKey,
    fileKeyStore,
    publicIdOf,
    randomSeed,
    sign,
    verifySignature,
    ROLES,
    type DeviceKey,
    type KeyStore,
    type Role,
} from './keys.js'
import { formatShareLink, parseShareLink, RIGHTS, SHARE_ORIGIN, type Rights, type ShareLink } from './link.js'

/** How much of the vault a share takes around its entry. */
export type ShareScope = 'note' | 'linked' | 'all'

/** The share's signed metadata, `.vault/share.json`. */
export interface ShareMetadata {
    v: 1
    /** The share key's public half, base64url. */
    id: string
    /** The device that made it. */
    creator: string
    created: number
    title?: string
    /** The note it was made from, and opens at. */
    entry: string
    scope: ShareScope
    history: boolean
    comments: boolean
    /** What replicates: every file taken, and the entry's comment folder
     *  (`comments/<name>/`) when comments are in, so new comments join. */
    paths: string[]
    /** Each tier's public key; `admin` is the share id. */
    tiers: Record<Role, string>
    /** The links the share may be handed out as. */
    rights: Rights[]
    /** Milliseconds since the epoch after which replicas take no writes. */
    expiry?: number
    /** For each file, the vault version it was taken from (the base for
     *  merging back), and with history every version copied. */
    files: Record<string, { version: string; versions?: string[] }>
    /** The share key's signature over the rest, canonical JSON, base64url. */
    signature: string
}

export interface CreateShareOptions {
    entry: string
    scope?: ShareScope
    /** Each file's earlier versions (default off). */
    includeHistory?: boolean
    /** The comments about the entry (default on). */
    includeComments?: boolean
    title?: string
    expiry?: number
    /** Where the share is kept. */
    store: VfsInterface
    /** The sharer's device key. Its vault's log should sign as it
     *  (`Vault.open(fs, { versions: { signer: device.signer } })`) for
     *  `follow` to carry the sharer's own edits into the share. */
    device: DeviceKey
    /** Mirror the vault's copies through the share (default on). */
    follow?: boolean
    /** Where the admin secret is kept (default `fileKeyStore(vault.fs)`,
     *  `.vault/keys/`). */
    keys?: KeyStore
    /** The clock (tests). */
    now?: () => number
}

const encoder = new TextEncoder()
const COMMENTS = 'comments/'

/** Where comments on `note` are written (the editor's `commentsFolderFor`):
 *  `comments/` and the note's path without `.md`, so the share of
 *  `notes/plan.md` takes `comments/notes/plan/` and never the comments on
 *  another `plan.md` (keyed by the name alone, they shared one folder). A
 *  note at the root keeps `comments/<name>/`, as before. */
export function commentFolderOf(note: string): string {
    return `${COMMENTS}${normalizePath(note).replace(/\.md$/i, '')}/`
}

/**
 * Whether a folder entry of a share's `paths` (`comments/plan/`) holds
 * `path`: a document directly in it, never one in a folder under it. The
 * comment folder of `plan.md` is a prefix of the comment folder of
 * `plan/secret.md` (`comments/plan/secret/`): taken as a prefix, a share
 * of `plan.md` carried the comments on an unshared note (m4 critique, the
 * comment-folder leak). Every comment on a note, and every reply in its
 * thread, sits directly in the note's folder (the editor's
 * `commentsFolderFor`).
 */
export function inFolderEntry(folder: string, path: string): boolean {
    return path.startsWith(folder) && !path.slice(folder.length).includes('/')
}

// ── The share ────────────────────────────────────────────────────────────────

export class Share {
    readonly log: VersionLog
    readonly auth: AuthLog
    /** The tier secrets this replica holds, highest first derived down. */
    readonly secrets: Partial<Record<Role, Uint8Array>>
    /** The vault this share follows, when it does. */
    following: Follow | null = null
    private readonly now: () => number

    constructor(
        readonly store: VfsInterface,
        readonly metadata: ShareMetadata,
        readonly device: DeviceKey,
        secrets: Partial<Record<Role, Uint8Array>>,
        options: { now?: () => number } = {},
    ) {
        this.now = options.now ?? Date.now
        this.secrets = secrets
        this.auth = new AuthLog(store, metadata, { now: this.now })
        this.log = new VersionLog(store, {
            signer: device.signer,
            verifier: ed25519Verifier,
            now: this.now,
            admit: (version, at) => this.refusal(version, at),
        })
    }

    get id(): string {
        return this.metadata.id
    }

    /** This device's role, by its grants. */
    get role(): Role | null {
        return this.auth.roleOf(this.device.id)
    }

    get expired(): boolean {
        return this.metadata.expiry !== undefined && this.now() > this.metadata.expiry
    }

    /** The highest tier secret held, as a link carries it. */
    secretFor(role: Role): string | null {
        const seed = this.secrets[role]
        return seed ? encodeKey(seed) : null
    }

    /** Stop following the vault. */
    close(): void {
        this.following?.close()
        this.following = null
    }

    /** The share's policy: why `version` may not land at `at`, or null. */
    private refusal(version: FileVersion, at: string): string | null {
        if (this.expired) return 'the share has expired'
        const listed = this.metadata.files[at]
        if (listed && (listed.version === version.id || listed.versions?.includes(version.id))) return null
        // Under a folder entry, only its own documents: a sub-folder is
        // another note's comments (`inFolderEntry`). The sync's scope takes
        // a folder entry as a prefix; this is where the share draws the line.
        for (const path of [at, version.path].filter((p): p is string => typeof p === 'string').map((p) => normalizePath(p))) {
            if (this.metadata.files[path]) continue
            if (this.metadata.paths.some((entry) => entry.endsWith('/') && path.startsWith(entry) && !inFolderEntry(entry, path))) return `${path} is under a folder of the share, not in it`
        }
        if (!version.author || !version.signature) return 'it is not signed'
        const role = this.auth.roleOf(version.author)
        if (!role) return `${version.author.slice(0, 8)} holds no grant`
        // Every path the version touches: where it lands, where it was
        // written, and where a move took it from or to.
        const touched = [at, version.path, version.movedTo, version.from].filter((p): p is string => typeof p === 'string')
        for (const path of new Set(touched.map((p) => normalizePath(p)))) {
            if (!path || isHidden(path)) return 'a share keeps no hidden path'
            const needed: Role = path.startsWith(COMMENTS) ? 'comment' : 'contribute'
            if (!covers(role, needed)) return `a ${role} grant may not write ${path}`
        }
        return null
    }
}

/** The metadata's signature checks out under its id, and the id is the
 *  admin tier's key. */
export function verifyMetadata(metadata: ShareMetadata): boolean {
    try {
        const { signature, ...body } = metadata
        if (metadata.v !== 1 || metadata.tiers?.admin !== metadata.id) return false
        return verifySignature(metadata.id, encoder.encode(canonical(body)), decodeKey(signature))
    } catch {
        return false
    }
}

async function readMetadata(store: VfsInterface): Promise<ShareMetadata | null> {
    const json = await store.readFile('.vault/share.json').catch(() => null)
    return json ? (JSON.parse(json) as ShareMetadata) : null
}

async function writeMetadata(store: VfsInterface, metadata: ShareMetadata): Promise<void> {
    if (!(await store.exists('.vault'))) await store.mkdir('.vault', { recursive: true })
    await store.writeFile('.vault/share.json', JSON.stringify(metadata, null, 2))
}

export interface OpenShareOptions {
    device: DeviceKey
    /** A tier secret (a link's), base64url, and the role it is for: the
     *  holder issues themselves a grant if they hold none as high. */
    secret?: string
    role?: Role
    now?: () => number
}

/** Open the share kept in `store`: read and verify its metadata (throws if
 *  it does not verify), load its auth log, and join with `secret`. */
export async function openShare(store: VfsInterface, options: OpenShareOptions): Promise<Share> {
    const metadata = await readMetadata(store)
    if (!metadata) throw new Error('No share here: .vault/share.json is missing')
    if (!verifyMetadata(metadata)) throw new Error(`The share's metadata does not verify`)
    let secrets: Partial<Record<Role, Uint8Array>> = {}
    if (options.secret) {
        const role = options.role ?? 'read'
        secrets = deriveSecrets(role, decodeKey(options.secret))
        if (publicIdOf(secrets[role]!) !== metadata.tiers[role]) throw new Error(`The secret is not this share's ${role} secret`)
    }
    const share = new Share(store, metadata, options.device, secrets, { now: options.now })
    await share.auth.load()
    // Join: the highest tier held grants this device that role.
    const held = [...ROLES].reverse().find((role) => secrets[role])
    if (held && !covers(share.role, held)) await share.auth.grant(secrets[held]!, { subject: options.device.id, role: held })
    return share
}

// ── Making one ───────────────────────────────────────────────────────────────

/** The files a share of `entry` takes: the note and everything it embeds
 *  (attachments, transcluded notes, theirs in turn); with `linked`, the
 *  notes it links to and what they embed; with comments, the comment
 *  documents about it; with `all`, the vault. */
export async function shareClosure(vault: Vault, entry: string, scope: ShareScope = 'note', comments = true): Promise<string[]> {
    if (scope === 'all') return vault.paths()
    const out = new Set<string>()
    const parsedOf = async (note: string) => (isNote(note) ? parseNote(await vault.fs.readFile(note)) : null)
    const linksOf = async (note: string) => (await parsedOf(note))?.links ?? []
    const resolve = async (target: string, from: string, link: Parameters<typeof syntaxOf>[0]) => {
        if (!target.trim()) return null
        const found = await vault.links.resolve(target, from, syntaxOf(link))
        return found?.exists ? found.path : null
    }
    const take = async (path: string): Promise<void> => {
        if (out.has(path)) return
        out.add(path)
        const parsed = await parsedOf(path)
        for (const link of parsed?.links ?? []) {
            if (link.kind !== 'embed' && link.kind !== 'image') continue
            const target = await resolve(link.target, path, link)
            if (target) await take(target)
        }
        // A doodle's file is the note's picture, drawn in it: embedded. Its
        // path is the vault's as written (the editor opens it so).
        // Only an `.svg` that is no hidden path: a doodle fence naming
        // anything else (a private note) takes nothing into the share.
        for (const file of parsed?.doodles ?? []) if (/\.svg$/i.test(file) && !file.split('/').some((segment) => segment.startsWith('.')) && vault.paths().includes(file)) out.add(file)
    }
    await take(entry)
    if (scope === 'linked') {
        for (const link of await linksOf(entry)) {
            if (link.kind === 'embed' || link.kind === 'image') continue
            const target = await resolve(link.target, entry, link)
            if (target) await take(target)
        }
    }
    if (comments) {
        const folder = commentFolderOf(entry)
        for (const ref of await vault.comments.about(entry)) if (ref.source.startsWith(COMMENTS)) await take(ref.source)
        for (const path of vault.paths()) if (inFolderEntry(folder, path)) await take(path)
    }
    return [...out].sort()
}

/**
 * Make a share of `options.entry` in `options.store`: the closure copied
 * with its versions (the vault's own records, so the vault and the share
 * agree on them and a later merge is a fast-forward), the metadata signed
 * by a new share key, and an admin grant for the sharer's device. The vault
 * keeps the metadata and admin secret in `.vault/shares/<id>.json`.
 */
export async function createShare(vault: Vault, options: CreateShareOptions): Promise<Share> {
    const now = options.now ?? Date.now
    const scope = options.scope ?? 'note'
    const comments = options.includeComments ?? true
    const history = options.includeHistory ?? false
    const paths = await shareClosure(vault, options.entry, scope, comments)

    // The versions each file is taken at.
    const files: ShareMetadata['files'] = {}
    const taken = new Map<string, FileVersion[]>()
    for (const path of paths) {
        const head = await vault.versions.head(path)
        if (!head) continue
        const versions = history ? (await vault.versions.versions(path)).filter((v) => !v.derived) : [head]
        taken.set(path, versions)
        files[path] = history ? { version: head.id, versions: versions.map((v) => v.id) } : { version: head.id }
    }

    const seed = randomSeed()
    const secrets = deriveSecrets('admin', seed)
    const tiers = Object.fromEntries(ROLES.map((role) => [role, publicIdOf(secrets[role]!)])) as Record<Role, string>
    const body: Omit<ShareMetadata, 'signature'> = {
        v: 1,
        id: tiers.admin,
        creator: options.device.id,
        created: now(),
        ...(options.title !== undefined ? { title: options.title } : {}),
        entry: options.entry,
        scope,
        history,
        comments,
        paths: [...Object.keys(files), ...(comments ? [commentFolderOf(options.entry)] : [])].sort(),
        tiers,
        rights: ['read', 'comment', 'edit'],
        ...(options.expiry !== undefined ? { expiry: options.expiry } : {}),
        files,
    }
    const metadata: ShareMetadata = { ...body, signature: encodeKey(sign(seed, encoder.encode(canonical(body)))) }
    await writeMetadata(options.store, metadata)

    const share = new Share(options.store, metadata, options.device, secrets, { now })
    await share.auth.grant(seed, { subject: options.device.id, role: 'admin' })

    // The files, as the share log's first versions: applied, so the share's
    // own rules hold from the first byte.
    for (const [path, versions] of taken) {
        const objects = new Map<string, Uint8Array>()
        for (const v of versions) if (!v.deleted && !objects.has(v.content)) objects.set(v.content, await vault.versions.read(v))
        const result = await share.log.apply(path, versions, objects)
        if (result.refused.length) throw new Error(`${path} could not be shared: ${result.refused[0].reason}`)
    }

    await (options.keys ?? fileKeyStore(vault.fs)).set(`share-${metadata.id}`, seed)
    await vault.fs.mkdir('.vault/shares', { recursive: true })
    await vault.fs.writeFile(`.vault/shares/${metadata.id}.json`, JSON.stringify(metadata, null, 2))

    if (options.follow !== false) share.following = followShare(vault, share)
    return share
}

// ── The link ─────────────────────────────────────────────────────────────────

export interface ShareLinkOptions {
    rights: Rights
    /** The holders a joiner may reach, as their transports write addresses. */
    peers: string[]
    /** Where the editor opens (default the entry). */
    open?: string
    /** The entry's version the sharer saw (default its head in the share). */
    at?: string
    /** A title before any bytes arrive (default the share's). */
    name?: string
    base?: string
}

/** The link for `share` with `rights`: needs the tier secret, which a
 *  holder has for their own tier and those below. */
export async function shareLink(share: Share, options: ShareLinkOptions): Promise<string> {
    const role = RIGHTS[options.rights].role
    const secret = share.secretFor(role)
    if (!secret) throw new Error(`This replica holds no ${role} secret, so it cannot make a ${options.rights} link`)
    const at = options.at ?? (await share.log.head(share.metadata.entry))?.id
    const name = options.name ?? share.metadata.title
    return formatShareLink(
        {
            share: share.id,
            rights: options.rights,
            secret,
            peers: options.peers,
            open: options.open ?? share.metadata.entry,
            ...(at ? { at } : {}),
            ...(name !== undefined ? { name } : {}),
        },
        options.base ?? SHARE_ORIGIN,
    )
}

export { parseShareLink, formatShareLink, type ShareLink, type Rights }

// ── Replication ──────────────────────────────────────────────────────────────

/** The transport channel a share's connections are opened on, so one
 *  endpoint serves several shares. */
export const shareChannel = (id: string) => `ezco/share/${id}`

/**
 * What a share adds to a sync session: its scope (the share's own paths,
 * nothing else of the store, never `.vault/`), its request kinds, and the
 * gate. A connection is answered only once the other end holds a grant of
 * at least `read` that this replica has verified, for the very key the
 * transport says is at the other end; it presents it with `share.hello`,
 * the one request answered before. `trusted` (an in-page port to the
 * sharer's own vault) skips the gate.
 */
function shareSession(share: Share, options: { trusted?: boolean } = {}): Pick<SyncOptions, 'paths' | 'handlers' | 'beforeSync' | 'authorize' | 'open'> {
    return {
        paths: share.metadata.paths,
        open: ['share.hello'],
        ...(options.trusted ? {} : { authorize: (remote: string | undefined) => !!remote && covers(share.auth.roleOf(remote), 'read') }),
        handlers: {
            'share.hello': (records: AuthRecord[]) => share.auth.addAll(Array.isArray(records) ? records : []),
            'share.meta': () => share.metadata,
            'share.auth.ids': () => share.auth.all().map((r) => r.id),
            'share.auth.get': (ids: string[]) => share.auth.all().filter((r) => ids.includes(r.id)),
        },
        async beforeSync(remote: Peer) {
            try {
                await remote.call('share.hello', share.auth.all())
            } catch (error) {
                // A plain replica (a following vault) has no auth log to trade.
                if (/No method/.test(String((error as Error).message))) return
                throw error
            }
            const theirs = await remote.call<string[]>('share.auth.ids')
            const missing = theirs.filter((id) => !share.auth.has(id))
            if (missing.length) await share.auth.addAll(await remote.call<AuthRecord[]>('share.auth.get', missing))
        },
    }
}

/** Keep `share` replicated with every holder `transport` reaches or is
 *  reached by, on the share's channel. The transport's identity must be
 *  this replica's device key (a grant names the key the transport proves).
 *  Refuses to start once the share has expired. */
export function replicateShare(share: Share, transport: Transport, options: ReplicateOptions = {}): Replication {
    if (share.expired) throw new Error('The share has expired')
    if (transport.identity !== share.device.id) throw new Error(`The transport's identity is not this share's device key`)
    return replicate(share.log, transport, { ...options, ...shareSession(share), channel: shareChannel(share.id) })
}

export interface JoinShareOptions extends Omit<OpenShareOptions, 'secret' | 'role'> {
    /** Where to keep the share (memory for a link not trusted). */
    store: VfsInterface
    transport: Transport
}

/**
 * Join the share a link names: ask its peers in turn for the metadata (one
 * that does not answer, or answers with metadata that does not verify under
 * the share id, is skipped), open it with the link's secret, which issues
 * this device its grant. Replication is the caller's: `replicateShare` with
 * the link's peers.
 */
export async function joinShare(link: string | ShareLink, options: JoinShareOptions): Promise<Share> {
    const parsed = typeof link === 'string' ? parseShareLink(link) : link
    if (!parsed) throw new Error('Not a share link')
    const role = RIGHTS[parsed.rights].role
    let metadata = await readMetadata(options.store)
    // The grant this device presents: made from the link's secret alone,
    // since the metadata that would check it is what it is asked for.
    const grant = makeGrant(decodeKey(parsed.secret), { subject: options.device.id, role, prev: null, time: (options.now ?? Date.now)() })
    for (const address of metadata ? [] : parsed.peers) {
        try {
            const connection = await options.transport.connect(address, shareChannel(parsed.share))
            const remote = peer(connection)
            try {
                await remote.call('share.hello', [grant])
                const offered = await remote.call<ShareMetadata>('share.meta')
                if (offered?.id === parsed.share && verifyMetadata(offered)) metadata = offered
            } finally {
                remote.close()
            }
        } catch {
            // Skipped: the next peer may answer.
        }
        if (metadata) {
            await writeMetadata(options.store, metadata)
            await new AuthLog(options.store, metadata).keep(grant)
            break
        }
    }
    if (!metadata) throw new Error('No peer in the link answered for the share')
    return openShare(options.store, { ...options, secret: parsed.secret, role })
}

// ── The vault's side ─────────────────────────────────────────────────────────

/** The vault's copies kept in step with a share. */
export interface Follow {
    idle(): Promise<void>
    close(): void
}

/** Every version of `path` in `log` before `id` (its ancestors). */
async function ancestorsOf(log: VersionLog, path: string, id: string): Promise<Set<string>> {
    const all = new Map((await log.versions(path)).map((v) => [v.id, v]))
    const out = new Set<string>()
    const stack = [...(all.get(id)?.parents ?? [])]
    while (stack.length) {
        const next = stack.pop()!
        if (out.has(next)) continue
        out.add(next)
        stack.push(...(all.get(next)?.parents ?? []))
    }
    return out
}

/**
 * Mirror the vault's copies of the shared files through the share, by the
 * same replication over an in-page port: an edit in the share reaches the
 * vault's copy, and the vault's own edits (signed by a key the share grants)
 * reach the share. A collaborator's write that crosses one of the vault's
 * lands as a conflict copy. The vault offers nothing of a file from before
 * it was shared, so a share without history never receives it.
 */
export function followShare(vault: Vault, share: Share): Follow {
    const network = memoryNetwork()
    const shareSide = network.transport(`share-${share.id}`)
    const vaultSide = network.transport('vault')
    const before = new Map<string, Promise<Set<string>>>()
    for (const [path, { version }] of Object.entries(share.metadata.files)) before.set(path, ancestorsOf(vault.versions, path, version))
    const offer = async (version: FileVersion, path: string) => !(await before.get(path))?.has(version.id)
    const paths = share.metadata.paths
    const shareReplication = replicate(share.log, shareSide, { ...shareSession(share, { trusted: true }), watch: false })
    const vaultReplication = replicate(vault.versions, vaultSide, { paths, offer, peers: [shareSide.address] })
    return {
        async idle() {
            await vaultReplication.idle()
            await shareReplication.idle()
            await vaultReplication.idle()
        },
        close() {
            vaultReplication.close()
            shareReplication.close()
            vaultSide.close()
            shareSide.close()
        },
    }
}

/**
 * "Import into my vault": copy the share's files and their versions into
 * `vault`, one way (nothing of the vault goes to the share). The versions
 * are the share's own, those the metadata records among them, so importing
 * again later is a merge: what changed in the share since arrives as new
 * versions on those, and a file the recipient changed meanwhile keeps its
 * change and gets a conflict copy.
 */
export async function importShare(vault: Vault, share: Share): Promise<PullReport> {
    const { port1, port2 } = new MessageChannel()
    const served = serveSync(share.log, port2, shareSession(share, { trusted: true }))
    const session = serveSync(vault.versions, port1, { paths: share.metadata.paths, offer: () => false })
    try {
        return (await session.sync()).pulled
    } finally {
        session.close()
        served.close()
    }
}

/** Reopen a share the vault made, as its admin, with the secret from
 *  `keys` (default the vault's `fileKeyStore`). */
export async function openOwnShare(vault: Vault, store: VfsInterface, device: DeviceKey, options: { now?: () => number; keys?: KeyStore } = {}): Promise<Share> {
    const metadata = await readMetadata(store)
    if (!metadata) throw new Error('No share here')
    const seed = await (options.keys ?? fileKeyStore(vault.fs)).get(`share-${metadata.id}`)
    if (!seed) throw new Error(`No admin secret is kept for share ${metadata.id}`)
    return openShare(store, { device, secret: encodeKey(seed), role: 'admin', now: options.now })
}

/** The folder a share's comments are written in (exported for hosts). */
export const shareCommentFolder = (share: Share) => commentFolderOf(share.metadata.entry)
