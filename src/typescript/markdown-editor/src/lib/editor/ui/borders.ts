// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The chrome's design (`appearance.borders`, mission 11): `lines`, where
 * hairlines tell the window's parts apart (the default), or `none`, the
 * borderless design, where surface steps, space and shadow do
 * (docs/borderless.md; the tokens are at the head of styles.ts).
 *
 * As with the theme, the editor only keeps the choice: **the host applies
 * it**, as `data-borders` on the element that carries its `data-theme`
 * (the document's root, so the menus appended to the body follow). What a
 * host needs is here: `applyBorders` to set the attribute, and
 * `followBorders` to keep it on the setting, with a copy of the host's own
 * for the first paint (the settings are a file, read some hundreds of
 * milliseconds after the first frame: without the copy a borderless window
 * would open with lines and lose them).
 */
import { BORDERS_ATTRIBUTE } from '../styles'

/** The two designs. */
export type BordersChoice = 'lines' | 'none'

/** The designs as a control offers them, in plain words. */
export const BORDERS_CHOICES: readonly { value: BordersChoice; label: string }[] = [
    { value: 'lines', label: 'Lines' },
    { value: 'none', label: 'Borderless' },
]

const asChoice = (value: unknown): BordersChoice => (value === 'none' ? 'none' : 'lines')

/**
 * Draw `root` (the document's by default) in `choice`. `lines` takes the
 * attribute away: it is what a page that never heard of the setting is.
 */
export function applyBorders(choice: BordersChoice, root: Element = document.documentElement): void {
    if (choice === 'none') root.setAttribute(BORDERS_ATTRIBUTE, 'none')
    else root.removeAttribute(BORDERS_ATTRIBUTE)
}

/** The design `root` is drawn in now. */
export function bordersOf(root: Element = document.documentElement): BordersChoice {
    return asChoice(root.getAttribute(BORDERS_ATTRIBUTE))
}

/** The host's copy of the choice (`key` in `storage`), or `lines`. */
export function storedBorders(key: string, storage: Pick<Storage, 'getItem'> = localStorage): BordersChoice {
    try {
        return asChoice(storage.getItem(key))
    } catch {
        // No storage (a sandboxed frame): the default.
        return 'lines'
    }
}

export interface FollowBordersOptions {
    /** Where the attribute goes: the document's root by default. */
    root?: Element
    /** The host's copy for the first paint: a key in `storage`
     *  (`localStorage` by default). Left out, nothing is kept. */
    key?: string
    storage?: Pick<Storage, 'getItem' | 'setItem'>
    /** Whether the settings have been read: until they have, `get`
     *  answers the schema's default, which must not repaint a window
     *  opened from its copy (nor overwrite the copy). */
    loaded?: () => boolean
}

/**
 * Keep `root` on the setting from here on: painted from the host's copy at
 * once, then from `settings` whenever they change (the settings page, the
 * palette, the file edited by hand or by a sync), the copy kept as their
 * mirror. `settings` is an editor's (`settingsOf(editor)`) or a
 * workspace's (`workspace.settings`). Returns what stops it.
 */
export function followBorders(
    settings: { get(path: 'appearance.borders'): unknown; subscribe(listener: () => void): () => void },
    options: FollowBordersOptions = {},
): () => void {
    const root = options.root ?? document.documentElement
    const storage = options.storage ?? (options.key ? localStorage : undefined)
    if (options.key) applyBorders(storedBorders(options.key, storage), root)
    const follow = () => {
        if (options.loaded && !options.loaded()) return
        const choice = asChoice(settings.get('appearance.borders'))
        applyBorders(choice, root)
        if (options.key) {
            try {
                storage?.setItem(options.key, choice)
            } catch {
                // The copy is a convenience: a full or forbidden store
                // costs one frame of lines at the next launch, no more.
            }
        }
    }
    const stop = settings.subscribe(follow)
    follow()
    return stop
}
