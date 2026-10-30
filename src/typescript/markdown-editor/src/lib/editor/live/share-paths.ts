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
