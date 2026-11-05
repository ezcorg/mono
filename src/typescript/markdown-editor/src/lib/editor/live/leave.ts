// SPDX-License-Identifier: AGPL-3.0-only
import type { Editor } from '@tiptap/core'
import { persistenceOf } from '../extensions/filesystem'
import { liveOf } from './live'
import { shareOf } from './share'

// ==============================================================================
// Leaving a joined share
// ==============================================================================
//
// Before a joined share was kept across a reload, a reload was the way out
// of one; now "Leave share" is (the Commands), and Clear vault on a joiner
// leaves first, so it clears the person's own vault, not the share's copy.

/**
 * Leave the share joined here: live mode stopped (the host told `bye`), the
 * share closed and its replication with it, the host told to forget the
 * kept link (no rejoin on reload), and the editor back on the person's own
 * files, on the note it had open before the join when that is there (a
 * `?join` page's vault is empty: the page is left empty). The share's
 * store stays (pasting the link again joins again). False when no share is
 * joined here (the sharer's side has nothing to leave).
 */
export async function leaveShare(editor: Editor): Promise<boolean> {
    const share = shareOf(editor)
    const from = share?.joinedFrom()
    const persistence = persistenceOf(editor)
    if (!share || !from || !persistence) return false
    // The share joined here whose note is shown (a joiner may hold
    // several: the others stay open, their notes left live).
    const id = share.state?.share.id
    await liveOf(editor)?.stop()
    share.forget(id)
    // The share's copy put down (what was typed in it written to it), then
    // the person's own files again.
    await persistence.close()
    persistence.options.fs = from.fs
    persistence.options.versions = from.versions
    share.leftShare()
    if (from.path && from.fs && (await from.fs.exists(from.path).catch(() => false))) await persistence.loadFile(from.path)
    return true
}
