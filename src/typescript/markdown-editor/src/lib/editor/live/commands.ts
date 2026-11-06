// SPDX-License-Identifier: AGPL-3.0-only
import type { Editor } from '@tiptap/core'
import type { SlashCommand } from '../extensions/slash-commands'
import { settingsOf } from '../settings'
import { liveOf } from './live'
import { openShareDialog, openShareLinkDialog } from './share-dialog'
import { leaveShare } from './leave'
import { shareOf } from './share'
import { ownStretchesOf, withdrawAll, withdrawSelected } from './own-suggestions'

/**
 * The palette's sharing and live-mode commands (the toolbar's editor
 * commands, ⇧⌘P), offered when the host gave `share` or `live`. They are
 * the palette's only: none is in the slash menu, as none writes into the
 * note.
 */
export function liveCommands(given: { share: boolean; live: boolean }): SlashCommand[] {
    const commands: SlashCommand[] = []
    if (given.share) {
        commands.push(
            { title: 'Share this note…', description: 'Make a link to this note: what to share, who may read, comment or edit', kind: 'action', command: ({ editor }) => openShareDialog(editor as Editor) },
            { title: 'Open share link…', description: 'Join a shared note from its link', kind: 'action', command: ({ editor }) => openShareLinkDialog(editor as Editor) },
            {
                title: 'Leave share',
                description: 'Close the share joined here and go back to your own files; the link joins again',
                kind: 'action',
                when: (editor) => !!shareOf(editor as Editor)?.joinedFrom(),
                command: ({ editor }) => void leaveShare(editor as Editor).catch((error) => console.warn('Leave share:', error)),
            },
        )
    }
    if (given.live) {
        commands.push(
            // One of the pair, by state: "Edit live" while the note is not
            // live, "Stop editing live" while it is. Not offered on a note
            // the open share does not cover (its text would go to the
            // share's holders).
            {
                title: 'Edit live',
                description: 'Edit this note with others at the same time, every change signed',
                kind: 'action',
                when: (editor) => !liveOf(editor as Editor)?.live && liveOf(editor as Editor)?.mayGoLive() !== false,
                command: ({ editor }) => void liveOf(editor as Editor)?.start().catch((error) => console.warn('Edit live:', error)),
            },
            {
                title: 'Stop editing live',
                description: 'Leave live editing; the history is kept',
                kind: 'action',
                when: (editor) => !!liveOf(editor as Editor)?.live,
                command: ({ editor }) => void liveOf(editor as Editor)?.stop(),
            },
            // A suggester's own pending suggestions taken back: those the
            // selection touches, or all (each stretch also has its ×).
            {
                title: 'Withdraw selected suggestions',
                description: 'Take back your pending suggestions the selection touches',
                kind: 'action',
                when: (editor) => {
                    const { from, to, empty } = (editor as Editor).state.selection
                    return !empty && ownStretchesOf(editor as Editor).some((stretch) => stretch.from <= to && stretch.to >= from)
                },
                command: ({ editor }) => {
                    const live = liveOf(editor as Editor)
                    if (live) withdrawSelected(editor as Editor, live)
                },
            },
            {
                title: 'Withdraw all my suggestions',
                description: 'Take back every suggestion of yours still pending in this note',
                kind: 'action',
                when: (editor) => ownStretchesOf(editor as Editor).length > 0,
                command: ({ editor }) => {
                    const live = liveOf(editor as Editor)
                    if (live) withdrawAll(editor as Editor, live)
                },
            },
            {
                title: 'Show who wrote what',
                description: 'Tint each writer’s text in a live note (or stop)',
                kind: 'action',
                command: ({ editor }) => {
                    const settings = settingsOf(editor as Editor)
                    if (settings) void settings.set('live.showAuthors', !settings.get('live.showAuthors'))
                },
            },
        )
    }
    return commands
}
