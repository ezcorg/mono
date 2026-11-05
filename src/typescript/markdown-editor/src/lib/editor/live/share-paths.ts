// SPDX-License-Identifier: AGPL-3.0-only
// ==============================================================================
// Which files a share may write on the replica that holds the vault
// ==============================================================================
//
// A fence names a file by a path typed by whoever made it. Live, the note's
// writer writes named fences through to their files (`fence-files.ts`), and
// a suggestion's file is created when accepted: a path from a peer would
// otherwise reach anywhere in the host's vault (`.settings/global.yaml`,
// which the editor watches; `.vault/…`; `../escape.md`, normalised to the
// root). The rule: a share writes only the files its metadata's paths cover,
// and never a hidden path, whoever named it. An edit grant covers the
// share's documents, not the host's vault.

/** Files the person at this editor named in a fence's own field while
 *  their replica wrote the note (live mode's writer, the sharer): their
 *  own new files, consented to by naming them, as off line (item 3 of
 *  m4-files-collab.md). Covered by the share for this session
 *  (`ShareStorage.covers`), so the writer writes them and their blocks
 *  stay the note's text. Not kept across a reload.
 *  TODO: keep them with the share (its paths), so a reload keeps them covered. */
const ownNames = new WeakMap<object, Set<string>>()
export function nameOwn(editor: object, path: string): void {
    if (!ownNames.has(editor)) ownNames.set(editor, new Set())
    ownNames.get(editor)!.add(path)
}
export const namedOwn = (editor: object, path: string): boolean => !!ownNames.get(editor)?.has(path)

/** A path as the vault keys it, or null when it is not one a fence may name
 *  (empty, absolute, `.` or `..` segments, a backslash). */
export function vaultPath(path: string): string | null {
    if (!path || path.startsWith('/') || path.includes('\\')) return null
    const segments = path.split('/')
    if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) return null
    return segments.join('/')
}

/** A hidden path: any segment starting with `.` (`.settings/…`, `.vault/…`,
 *  a stand-in `.note.1.ts`): the vault's own, never a share's to write. */
export const isHiddenPath = (path: string) => path.split('/').some((segment) => segment.startsWith('.'))

/** Whether a fence named `path` may ever be written to the vault from a
 *  share: a vault path, not hidden. `ShareStorage.covers` applies it
 *  beside the share's own paths. */
export const writablePath = (path: string): boolean => {
    const clean = vaultPath(path)
    return clean !== null && !isHiddenPath(clean)
}
