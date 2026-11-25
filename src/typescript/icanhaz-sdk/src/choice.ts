// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The person's choice of host, and the last refusal: kept by the shell,
 * per install, outside any vault (where the vault is depends on it).
 */

/** `auto`: the daemon when it is there, else the platform's own.
 *  `platform`: never the daemon. `icanhaz`: the daemon or nothing. */
export type HostChoice = 'auto' | 'platform' | 'icanhaz'

export const isHostChoice = (value: unknown): value is HostChoice => value === 'auto' || value === 'platform' || value === 'icanhaz'

export interface ChoiceStore {
    /** The choice made, or null: the shell's default applies. */
    get(): HostChoice | null
    set(choice: HostChoice): void
    /** What the daemon's refusal said, when the last answer was one. */
    refused(): string | null
    setRefused(detail: string | null): void
    /** The host the last start landed on: a start that lands elsewhere
     *  says so. */
    last(): 'icanhaz' | 'platform' | null
    setLast(on: 'icanhaz' | 'platform'): void
    /** Where the daemon keeps its files, once learned (asked once, not at
     *  every start). */
    root(): string | null
    setRoot(root: string | null): void
}

/** A choice kept in a `Storage` (the window's `localStorage`). */
export function storedChoice(storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>, key = 'ezco.host'): ChoiceStore {
    return {
        get() {
            const value = storage.getItem(key)
            return isHostChoice(value) ? value : null
        },
        set: (choice) => storage.setItem(key, choice),
        refused: () => storage.getItem(`${key}.refused`),
        setRefused(detail) {
            if (detail === null) storage.removeItem(`${key}.refused`)
            else storage.setItem(`${key}.refused`, detail)
        },
        last() {
            const value = storage.getItem(`${key}.last`)
            return value === 'icanhaz' || value === 'platform' ? value : null
        },
        setLast: (on) => storage.setItem(`${key}.last`, on),
        root: () => storage.getItem(`${key}.root`),
        setRoot(root) {
            if (root === null) storage.removeItem(`${key}.root`)
            else storage.setItem(`${key}.root`, root)
        },
    }
}

/** A choice kept nowhere: a test's, or one load's (`?host=`). */
export function memoryChoice(choice: HostChoice | null = null): ChoiceStore {
    let refused: string | null = null
    let last: 'icanhaz' | 'platform' | null = null
    let root: string | null = null
    return {
        get: () => choice,
        set: (next) => void (choice = next),
        refused: () => refused,
        setRefused: (detail) => void (refused = detail),
        last: () => last,
        setLast: (on) => void (last = on),
        root: () => root,
        setRoot: (next) => void (root = next),
    }
}
