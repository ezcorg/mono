// SPDX-License-Identifier: AGPL-3.0-only
// ==============================================================================
// The vault being prepared: a host's loading state (a snapshot's restore)
// ==============================================================================
//
// A host whose vault opens slowly the first time (the demo restores a
// snapshot of the package into the browser's store: seconds, a minute in
// Firefox's OPFS) makes the editor at once over a filesystem not open yet
// (storage's `deferredVfs`) and says how far the opening has come:
//
//     const opening = browserVfs('notes', { snapshot, onProgress: (p) => showVaultProgress(editor, p) })
//     opening.finally(() => showVaultProgress(editor, null))
//
// The editor draws it where the toolbar says what a command is doing: one
// status line in the toolbar's list ("Preparing the vault… 120/240",
// codeblock's `ToolbarCore.showProgress`, the same line a code block on
// its own shows), its text changed in place as the count moves, gone when
// the host says null. Nothing is shown for a vault that opens with
// nothing to restore (storage says nothing then). The test surface reads
// it (`busy: 'restore'` while it lasts, `restore`: the last count).
//
// TODO: without a toolbar the count is the test surface's alone; a corner
// line at the chrome's end (`ui/chrome-end.ts`) would draw it there.

/** How far the host's preparation has come: `done` of `total` files. */
export interface VaultProgress {
    done: number
    total: number
    /** In place of "Preparing the vault…". */
    label?: string
}

/** The preparation failed (a snapshot that could not be read): said in
 *  the same line, in the danger colour, until put away. */
export interface VaultProgressError {
    error: string
}

const current = new WeakMap<object, VaultProgress>()
const last = new WeakMap<object, { done: number; total: number }>()
const failures = new WeakMap<object, string>()
const drawers = new WeakMap<object, (progress: VaultProgress | VaultProgressError | null) => void>()

/** Say how far the vault's preparation has come in `editor`'s chrome, or
 *  (null) that it is over. Before the toolbar is made it is kept, and drawn
 *  when the toolbar is (and again by a toolbar made anew: live mode's). */
export function showVaultProgress(editor: object, progress: VaultProgress | VaultProgressError | null): void {
    if (progress && 'error' in progress) {
        current.delete(editor)
        failures.set(editor, progress.error)
    } else if (progress) {
        current.set(editor, progress)
        last.set(editor, { done: progress.done, total: progress.total })
    } else current.delete(editor)
    drawers.get(editor)?.(progress)
}

/** The preparation under way (null when none), and the last count said
 *  (kept after the end, so a test can read what it came to). */
export function vaultProgressOf(editor: object): { active: VaultProgress | null; last: { done: number; total: number } | null; error: string | null } {
    return { active: current.get(editor) ?? null, last: last.get(editor) ?? null, error: failures.get(editor) ?? null }
}

/** Where `editor`'s toolbar draws the count (toolbar.ts), the one under way
 *  drawn at once. */
export function drawVaultProgressWith(editor: object, draw: (progress: VaultProgress | VaultProgressError | null) => void): void {
    drawers.set(editor, draw)
    const now = current.get(editor)
    if (now) draw(now)
}
