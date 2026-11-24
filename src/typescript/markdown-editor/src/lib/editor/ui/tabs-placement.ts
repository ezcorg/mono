// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Where a workspace's tabs are (`layout.tabs`, mission 10 item 4): in the
 * bar over each pane (`top`), or as a list in each pane's side panel
 * (`side`). What a control says and what it runs, for anything that holds
 * an editor and not its workspace: the window's menu, the settings page,
 * the palette.
 *
 * The workspace owns the choice (src/lib/workspace): it reads the setting,
 * draws every pane as it says at once, and binds each of its editors here.
 * So the editor's side imports nothing of the workspace, and an editor
 * that is in none (a single editor has no tabs) answers `null`: no menu
 * row, no control on the page.
 */

/** Where the tabs are: the bar over the note, or the side panel. */
export type TabsPlacement = 'top' | 'side'

interface Binding {
    get(): TabsPlacement
    set(where: TabsPlacement): void
}

const bindings = new WeakMap<object, Binding>()

/** A workspace's word to one of its editors (its own call, for each
 *  editor it makes). */
export function bindTabsPlacement(editor: object, binding: Binding): void {
    bindings.set(editor, binding)
}

/**
 * Where the tabs around `editor` are asked to be: the reader's wish, as
 * the workspace has it now (a choice just made included, before the
 * settings' files answer). `null` for an editor in no workspace.
 *
 * The wish, not what is drawn: with `side`, a pane whose side panel is
 * hidden, or too narrow to hold one, keeps its tabs in its bar.
 */
export function tabsPlacement(editor: object): TabsPlacement | null {
    return bindings.get(editor)?.get() ?? null
}

/**
 * Put the tabs around `editor` in the bar or the side panel: every pane of
 * its workspace drawn so at once, and `layout.tabs` written. False for an
 * editor in no workspace (nothing to move).
 */
export function setTabsPlacement(editor: object, where: TabsPlacement): boolean {
    const binding = bindings.get(editor)
    if (!binding) return false
    binding.set(where)
    return true
}
