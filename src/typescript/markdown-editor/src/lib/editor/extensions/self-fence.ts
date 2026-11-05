// SPDX-License-Identifier: AGPL-3.0-only
// ==============================================================================
// Which fences name the note they are in (self-fences, codeblock.ts)
// ==============================================================================
//
// A module of its own, importing nothing: the live modules (`fence-files.ts`,
// `workspace.ts`) ask it too, and codeblock.ts pulls in much they should not.

/** A vault path as fences and the persistence spell it, for comparing:
 *  no leading `./` or `/`. Fence paths are the vault's, not the note's
 *  folder's (the editor gives codeblock no `cwd`). */
const plainPath = (path: string) => path.replace(/^(\.\/|\/)+/, '');

/** Whether a fence naming `file` names the note `note` itself. */
export function namesNote(file: string | null | undefined, note: string | null | undefined): boolean {
    return !!file && !!note && plainPath(file) === plainPath(note);
}
