// SPDX-License-Identifier: AGPL-3.0-only
export * from './vfs.js'
export * from './path.js'
export { memoryVfs } from './memory.js'
export { Locks } from './lock.js'
export { fileOperations, pathTaken, type FileOperations, type CreateOptions } from './files.js'
export type { FileSearch, SearchHit, SearchOptions } from './search.js'
export {
    VersionLog,
    RefusedError,
    conflictCopyPath,
    conflictCopyName,
    settleVersions,
    type Settled,
    versionId,
    HEX64,
    toBase64,
    fromBase64,
    type Admit,
    type ApplyResult,
    type FileVersion,
    type PutResult,
    type Refusal,
    type Signer,
    type Verifier,
    type VersionLogOptions,
} from './versions.js'
export { mergeDoodle, mergeNoteDoodles, defaultMerge, type Merge, type MergeSides } from './merge.js'
export { serveVfs, remoteVfs, vfsPort, DISCONNECTED, type RemoteVfs, type PortLike } from './remote.js'
export { takeSnapshot, restoreSnapshot, type RestoreOptions, type RestoreProgress, type SnapshotNode, type TakeSnapshotOptions } from './snapshot.js'
export { deferredVfs } from './deferred.js'
export {
    exportVault,
    importVault,
    importBlockers,
    clearVault,
    vaultContents,
    vaultEntries,
    readZip,
    writeZip,
    crc32,
    NOT_EMPTY,
    type ArchiveEntry,
    type ImportOptions,
    type VaultContents,
} from './archive.js'
export { peer, streaming, type Peer } from './remote.js'
export { encodeCbor, decodeCbor } from './cbor.js'
export { memoryNetwork, messageChannelTransport, type Connection, type MemoryNetwork, type Transport } from './sync/transport.js'
export { framedPort, type ByteStream } from './sync/framing.js'
export { serveSync, sync, type PullReport, type SyncOptions, type SyncReport, type SyncSession } from './sync/protocol.js'
export { replicate, type ReplicateOptions, type Replication } from './sync/replicate.js'
