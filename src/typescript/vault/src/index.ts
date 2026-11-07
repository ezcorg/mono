// SPDX-License-Identifier: AGPL-3.0-only
export { Vault, type VaultOptions, type VaultLinks } from './vault.js'
export * from './links/types.js'
export {
    parseWikilink,
    formatWikilink,
    matchWikilinkAt,
    isExternalTarget,
    decodeDestination,
    encodeDestination,
    type Wikilink,
    type ScannedLink,
    type LinkKind,
} from './links/syntax.js'
export { parseNote, scanLinks, rewriteLinks, type ParsedNote, type Heading, type LineRange } from './parse.js'
export { newNotePath } from './links/resolve.js'
export { NOTE_EXTENSIONS, isNote, newNoteId, frontMatterOf, noteIdOf } from './note.js'
export { titleOf } from './search.js'
export { referencesIn, referencesOf, formatReference, spliceReference, type Reference, type CommentIndex, type CommentRef } from './comments.js'
export { referenceKey, reactionFolderOf, reactionFileOf, type Reaction, type ReactionTarget, type Reactions } from './reactions.js'
export { findTextFragment, formatTextFragment, parseTextFragment, textFragmentFor, type TextFragment, type TextMatch } from './quote.js'
export {
    Share,
    createShare,
    openShare,
    openOwnShare,
    joinShare,
    shareLink,
    shareClosure,
    replicateShare,
    followShare,
    importShare,
    verifyMetadata,
    shareCommentFolder,
    inFolderEntry,
    covered,
    shareChannel,
    type ShareMetadata,
    type ShareScope,
    type CreateShareOptions,
    type OpenShareOptions,
    type JoinShareOptions,
    type ShareLinkOptions,
    type Follow,
} from './share/share.js'
export { parseShareLink, formatShareLink, RIGHTS, SHARE_ORIGIN, type ShareLink, type Rights } from './share/link.js'
export { AuthLog, authRecordId, coverablePath, makeCoverage, makeGrant, type AuthRecord, type CoverageRecord, type GrantRecord } from './share/auth.js'
export { deviceKey, fileKeyStore, type KeyStore, deriveSecrets, publicIdOf, ed25519Verifier, encodeKey, decodeKey, covers, ROLES, type DeviceKey, type Role } from './share/keys.js'
