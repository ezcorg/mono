// SPDX-License-Identifier: AGPL-3.0-only
import type { Editor } from '@tiptap/core'
import type { SlashCommand } from '../extensions/slash-commands'
import { persistenceOf } from '../extensions/filesystem'
import { settingsOf } from '../settings'
import { setTabsPlacement, tabsPlacement } from '../ui/tabs-placement'
import { settingsPageOf } from '../extensions/settings-page'
import { foldsOf } from '../extensions/folding'
import { LIST_KIND_NAMES, nestedListKinds } from '../extensions/block-actions'
import { MENU_ICONS } from '../ui/icons'

/** Where a command writes a setting: the host's one settings where the
 *  editor is in a workspace (so every tab's editor hears the choice at
 *  once), as the settings page does, else the editor's own. */
const writerOf = (editor: Editor) => settingsPageOf(editor)?.host?.settings?.() ?? settingsOf(editor)

// ==============================================================================
// The palette's editor actions
// ==============================================================================
//
// The Commands mode (⇧⌘P, ⌥⌘P, `>` in the field) lists actions only: things
// that act on the editor (save, a panel shown or hidden), never a block put
// into the note, which is the `/` menu's job (`kind: 'insert'`). These are
// the editor's own, each offered only where it can act (`when`): an editor
// with no file has nothing to save, one with no file tree no panel to show.
// The sharing and live-mode actions are `live/commands.ts`'s; a host adds
// its own through `toolbar.commands`.
// The file commands and the settings (Open file, Create new file, Import,
// Settings) are the toolbar's own (codeblock's `ToolbarCore`), offered in
// the Commands mode after these.

/** Whether `editor` has the command `name` (its extension is loaded). */
/** The palette's command that folds a nested list's kinds. */
export const NESTED_LIST_COMMAND = 'Turn nested list into…'

const has = (editor: Editor, name: string) => typeof (editor.commands as unknown as Record<string, unknown>)[name] === 'function'

/** A panel's toggle, offered when the panel's extension is there. */
const panel = (title: string, description: string, name: string): SlashCommand => ({
    title,
    description,
    kind: 'action',
    when: (editor) => has(editor as Editor, name),
    command: ({ editor }) => (editor.commands as unknown as Record<string, () => boolean>)[name](),
})

/**
 * "Save as you type" on or off (`files.autosave`, in the chrome's scope):
 * the palette's pair of commands. Turned on with edits waiting, they are
 * written at once.
 */
export async function setAutosave(editor: Editor, on: boolean): Promise<void> {
    const settings = settingsOf(editor)
    if (!settings) return
    await settings.set('files.autosave', on)
    const persistence = persistenceOf(editor)
    if (on && persistence?.unsaved()) await persistence.save()
}

export function paletteCommands(): SlashCommand[] {
    const writes = (editor: Editor) => !!persistenceOf(editor)?.options.filepath
    return [
        {
            title: 'Save',
            description: 'Write the note to its file now (⌘S)',
            kind: 'action',
            when: (editor) => writes(editor as Editor),
            command: ({ editor }) => void persistenceOf(editor as Editor)?.save(),
        },
        // One of the pair, by state, as "Edit live" and "Stop editing live".
        {
            title: 'Save as you type',
            description: 'Write every edit to the file as it is made (files.autosave)',
            kind: 'action',
            when: (editor) => writes(editor as Editor) && !persistenceOf(editor as Editor)?.autoSave(),
            command: ({ editor }) => void setAutosave(editor as Editor, true),
        },
        {
            title: 'Stop saving as you type',
            description: 'Write edits only on Save (⌘S); a tab’s dot shows unsaved changes (files.autosave)',
            kind: 'action',
            when: (editor) => writes(editor as Editor) && !!persistenceOf(editor as Editor)?.autoSave(),
            command: ({ editor }) => void setAutosave(editor as Editor, false),
        },
        // A settings file that does not parse never leaves the reader stuck:
        // its text kept in a `.bak` beside it, the file written afresh from
        // what was last read (the save dot's menu had it; the field says
        // the trouble, `tellProblem` in toolbar.ts).
        // The settings page (a tab in a workspace, else in the note's
        // place): the app's menu's "Settings…", from the keys.
        {
            title: 'Open settings',
            description: 'The settings page: appearance, typing, notes, shortcuts',
            kind: 'action',
            when: (editor) => has(editor as Editor, 'openSettings'),
            command: ({ editor }) => void (editor.commands as unknown as { openSettings: () => boolean }).openSettings(),
        },
        {
            title: 'Repair the settings file',
            description: 'Keep the settings file’s text in a .bak beside it and write it afresh from what was last read',
            kind: 'action',
            when: (editor) => !!settingsOf(editor as Editor)?.trouble(),
            command: ({ editor }) => void settingsOf(editor as Editor)?.repair(),
        },
        {
            title: 'Fold this block',
            description: 'Fold the block the caret is in (a heading with its section) behind its first line',
            kind: 'action',
            when: (editor) => has(editor as Editor, 'foldSelection'),
            command: ({ editor }) => (editor as Editor).commands.foldSelection(),
        },
        {
            title: 'Unfold all',
            description: 'Open every fold in the note',
            kind: 'action',
            when: (editor) => has(editor as Editor, 'unfold') && foldsOf((editor as Editor).state).length > 0,
            command: ({ editor }) => {
                const ed = editor as Editor
                for (const fold of [...foldsOf(ed.state)].reverse()) ed.commands.unfold(fold.from)
            },
        },
        // A nested list's kind, while the selection is in or over one (host
        // review H1: the selection menu's, reached from the keys here too).
        // One command that folds the kinds (mission 11, A4: they were up
        // to five commands, "Nested list to bullets" and so on, flat in
        // the list, which is where the maintainer still saw them after
        // mission 10 folded the selection menu's): chosen, the list shows
        // the kinds, the one the list is marked.
        {
            title: NESTED_LIST_COMMAND,
            description: 'Turn the nested list the selection is in into another kind (bullets, dashes, numbers, letters, tasks), the list around it kept',
            kind: 'action',
            when: (editor) => nestedListKinds(editor as Editor).length > 0,
            // (Its kinds are what run: the palette opens them.)
            command: () => {},
            choices: (editor) =>
                nestedListKinds(editor as Editor).map((kind) => ({
                    title: LIST_KIND_NAMES[kind.kind],
                    // The kind's own mark, the one the menus' fold draws.
                    icon: MENU_ICONS[kind.kind],
                    current: kind.current,
                    run: () => kind.run(editor as Editor),
                })),
        },
        // A new folder (the file tree's; host review H10, critique C+D 1):
        // the tree shown, the folder named in place. "Create new file" is
        // the toolbar's own.
        {
            title: 'New folder',
            description: 'Make a folder in the vault (where the files panel’s selected row is) and name it',
            kind: 'action',
            when: (editor) => has(editor as Editor, 'newFolderInFileTree'),
            command: ({ editor }) => void (editor as Editor).commands.newFolderInFileTree(),
        },
        panel('Toggle files panel', 'Show or hide the vault’s files beside the note (⇧⌘E)', 'toggleFileTree'),
        // (No key in its words: `keys.sidePanel` is a setting, and the
        // button's title and the window's menu say the one in effect.)
        panel('Toggle side panel', 'Show or hide the side panel beside the note: the outline, the files', 'toggleSidePanel'),
        // Where a workspace's tabs are (`layout.tabs`, m10 item 4): the one
        // of the two that would change something, only in a workspace.
        {
            title: 'Show tabs in side panel',
            description: 'List this window’s tabs in the side panel, above the outline, instead of the bar over the note (layout.tabs)',
            kind: 'action',
            when: (editor) => tabsPlacement(editor as Editor) === 'top',
            command: ({ editor }) => void setTabsPlacement(editor as Editor, 'side'),
        },
        {
            title: 'Show tabs in top bar',
            description: 'Put this window’s tabs back in the bar over the note (layout.tabs)',
            kind: 'action',
            when: (editor) => tabsPlacement(editor as Editor) === 'side',
            command: ({ editor }) => void setTabsPlacement(editor as Editor, 'top'),
        },
        // The chrome's design (`appearance.borders`, m11 B): the one of the
        // two that would change something. Written through the host's
        // settings where there is one (a workspace's face over its
        // editors), so every tab's editor hears it at once.
        {
            title: 'Use borderless design',
            description: 'Tell the window’s parts apart by tints and space, with no lines round them (appearance.borders)',
            kind: 'action',
            when: (editor) => settingsOf(editor as Editor)?.get('appearance.borders') === 'lines',
            command: ({ editor }) => void writerOf(editor as Editor)?.set('appearance.borders', 'none'),
        },
        {
            title: 'Use lines design',
            description: 'Draw hairlines round the window’s bars, panels, cards, menus and fields again (appearance.borders)',
            kind: 'action',
            when: (editor) => settingsOf(editor as Editor)?.get('appearance.borders') === 'none',
            command: ({ editor }) => void writerOf(editor as Editor)?.set('appearance.borders', 'lines'),
        },
        panel('Toggle links panel', 'Show or hide the note’s links and backlinks (⇧⌘L)', 'toggleLinksPanel'),
        panel('Toggle comments panel', 'Show or hide the comments beside the note (⇧⌘M)', 'toggleCommentsPanel'),
        panel('Toggle history panel', 'Show or hide the note’s history beside it: who changed what and when; show, restore or undo a change (⌥⌘Y)', 'toggleHistoryPanel'),
    ]
}
