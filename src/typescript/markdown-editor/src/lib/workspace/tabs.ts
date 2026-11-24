// SPDX-License-Identifier: AGPL-3.0-only
/**
 * A tab group's model (`TabGroup`): the files a pane keeps open, in order,
 * one of them shown. No DOM and no editor: the workspace draws the tabs in
 * the pane's editor's toolbar (codeblock's strip) and loads the shown
 * tab's file into that editor. A host swaps this model for its own (tabs
 * restored at launch, kept in its own store) through `createWorkspace`'s
 * `tabs` option; the default is `createTabGroup`.
 */

/**
 * The "path" of a tab that shows the settings page instead of a file
 * (mission 10, item 1). A tab is a file or nothing; the settings page is
 * the one thing a tab holds that is neither, and rather than a second
 * kind of tab it is a reserved path the workspace recognises: no file is
 * read or written by this name (the workspace gives the tab's editor no
 * file, and shows the page in it), its title is "Settings", and a file
 * opened in the tab takes it over as it would a note's.
 */
export const SETTINGS_TAB = 'ezco:settings'

/** One tab: a file, the settings page (`SETTINGS_TAB`), or nothing yet
 *  (`path: null`, an empty tab whose field asks what to open). */
export interface WorkspaceTab {
    readonly id: string
    path: string | null
    /** What the tab says: the path, or `new tab` for an empty one. */
    title: string
    /** Edits not yet written (only the shown tab can have any: a switch
     *  writes the file it leaves). */
    dirty: boolean
}

/** What happened to a group's tabs. `index` is the tab's place after it. */
export type TabEvent =
    | { type: 'open'; tab: WorkspaceTab; index: number }
    | { type: 'close'; tab: WorkspaceTab }
    | { type: 'activate'; tab: WorkspaceTab; previous: WorkspaceTab | null }
    | { type: 'change'; tab: WorkspaceTab }
    | { type: 'move'; tab: WorkspaceTab; index: number }

/** A pane's tabs. Every change is said to the subscribers, after it is made. */
export interface TabGroup {
    readonly id: string
    tabs(): readonly WorkspaceTab[]
    /** The tab shown, or null for a group with no tab (the workspace never
     *  leaves one so: it closes the group instead). */
    active(): WorkspaceTab | null
    /** `path` in the shown tab (it becomes that file), or with `newTab` in
     *  a new tab at the end, shown (as a browser's and an editor's "+" put
     *  it). With no tab yet, a new one either way. */
    open(path: string | null, options?: { newTab?: boolean }): WorkspaceTab
    activate(id: string): void
    /** Take the tab out; the shown one closed, the tab after it is shown,
     *  else the one before. */
    close(id: string): void
    move(id: string, index: number): void
    update(id: string, patch: Partial<Pick<WorkspaceTab, 'path' | 'title' | 'dirty'>>): void
    subscribe(listener: (event: TabEvent) => void): () => void
}

export interface TabGroupInit {
    id: string
}

/** What a tab says for `path`. */
export const tabTitle = (path: string | null): string => (path === SETTINGS_TAB ? 'Settings' : path ?? 'new tab')

let tabs = 0

/** The default `TabGroup`: tabs in memory, for as long as the pane is. */
export function createTabGroup(init: TabGroupInit): TabGroup {
    let list: WorkspaceTab[] = []
    let shown: WorkspaceTab | null = null
    const listeners = new Set<(event: TabEvent) => void>()
    const say = (event: TabEvent) => {
        for (const listener of [...listeners]) listener(event)
    }
    const find = (id: string) => list.find((tab) => tab.id === id)

    const group: TabGroup = {
        id: init.id,
        tabs: () => list,
        active: () => shown,
        open(path, options) {
            if (shown && !options?.newTab) {
                group.update(shown.id, { path, title: tabTitle(path) })
                return shown
            }
            const tab: WorkspaceTab = { id: `tab-${++tabs}`, path, title: tabTitle(path), dirty: false }
            // At the end, whichever tab is shown (the maintainer: "created new
            // tabs are inserted ... at the end of the tab list").
            const index = list.length
            list = [...list, tab]
            say({ type: 'open', tab, index })
            group.activate(tab.id)
            return tab
        },
        activate(id) {
            const tab = find(id)
            if (!tab || tab === shown) return
            const previous = shown
            shown = tab
            say({ type: 'activate', tab, previous })
        },
        close(id) {
            const tab = find(id)
            if (!tab) return
            const index = list.indexOf(tab)
            list = list.filter((t) => t !== tab)
            const wasShown = tab === shown
            if (wasShown) shown = null
            say({ type: 'close', tab })
            if (wasShown) {
                const next = list[index] ?? list[index - 1]
                if (next) group.activate(next.id)
            }
        },
        move(id, index) {
            const tab = find(id)
            if (!tab) return
            const rest = list.filter((t) => t !== tab)
            const at = Math.max(0, Math.min(rest.length, index))
            list = [...rest.slice(0, at), tab, ...rest.slice(at)]
            say({ type: 'move', tab, index: at })
        },
        update(id, patch) {
            const tab = find(id)
            if (!tab) return
            const changed = (Object.keys(patch) as (keyof typeof patch)[]).some((key) => patch[key] !== undefined && tab[key] !== patch[key])
            if (!changed) return
            if (patch.path !== undefined) {
                tab.path = patch.path
                tab.title = patch.title ?? tabTitle(patch.path)
            } else if (patch.title !== undefined) tab.title = patch.title
            if (patch.dirty !== undefined) tab.dirty = patch.dirty
            say({ type: 'change', tab })
        },
        subscribe(listener) {
            listeners.add(listener)
            return () => listeners.delete(listener)
        },
    }
    return group
}
