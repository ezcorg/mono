// SPDX-License-Identifier: AGPL-3.0-only
/**
 * A style sheet of the reader's own, from the vault (`editor.css`, a vault
 * path): "it should be possible to change any editor styling in the editor
 * settings file". The file is read through the editor's filesystem, made
 * safe and scoped, and put in a `<style>` of this editor's after the
 * library's, so it wins; read again when the setting or the vault changes,
 * and taken out when the editor is destroyed.
 *
 * ## What the sheet may do
 *
 * It is the reader's own CSS in their own vault, and it never comes from a
 * peer: the settings file is a hidden path (`.settings/…`), which a share
 * never covers (live/share-paths.ts), so a joiner's editor names no sheet
 * but its own. But CSS fetches: `@import`, and any `url()` (a background,
 * a font, a cursor) is a request from the reader's page to whatever host it
 * names, the moment the rule applies. So the loader refuses them:
 *
 * - `@import` is dropped (the sheet is parsed as a constructed sheet, which
 *   takes none);
 * - a `url()` naming a vault path (relative to the sheet, or from the
 *   vault's root with `/`) is read through the filesystem and given as an
 *   object URL, as the note's images are; any other (`https:`, `//host`,
 *   `data:`, `blob:`) takes its declaration out, as does `image-set()`,
 *   `src()` or `cross-fade()` (strings in them are URLs too);
 * - what was refused, and a file that is not there, is said in the save
 *   dot's title and menu (`trouble()`), never thrown.
 *
 * ## Scope
 *
 * Every rule is nested under this editor's root (its `.ezco-mde` wrapper,
 * marked `data-ezco-mde-css`), so two editors on a page (a workspace's
 * panes) each take their own; `:root`, `html` and `body` in a selector mean
 * that root. `@font-face`, `@keyframes` and `@property` stand at the top
 * (they name things; nesting is not allowed for them). The menus float on
 * the page's body, outside the root: a rule for them is not reached
 * (TODO: a scope for the editor's popovers too).
 */
import { Extension, type Editor } from '@tiptap/core'
import { dirname, joinPath, type VfsInterface } from '@joinezco/storage'
import { settingsOf } from '../settings'
import { persistenceOf } from './filesystem'
import { objectUrlFor } from './assets'

export interface UserCssOptions {
    /** Be told when the vault changed (the host's, or the editor's own vault). */
    subscribe?: (listener: () => void) => () => void
}

export interface UserCssState {
    /** The vault path the setting names; null for none. */
    path: string | null
    /** Whether a sheet from it is applied. */
    applied: boolean
    /** What was refused or went wrong, in words; empty when all is well. */
    problems: string[]
    /** How many times the sheet's text was put in (a change, not a re-read). */
    writes: number
    /** A read under way. */
    busy: boolean
}

export interface UserCssStorage {
    state(): UserCssState
    /** A line for the toolbar's field: what is wrong with the sheet, or null. */
    trouble(): string | null
    /** Read the file again now. */
    reload(): Promise<void>
    subscribe(listener: () => void): () => void
}

export const userCssOf = (editor: Editor): UserCssStorage | undefined => (editor.storage as unknown as { userCss?: UserCssStorage }).userCss

let instances = 0

// ==============================================================================
// Making a sheet safe
// ==============================================================================

/** The URL functions a sheet may fetch through besides `url()`: refused whole. */
const FETCHING = /\b(?:image-set|-webkit-image-set|src|cross-fade|-webkit-cross-fade)\(/i

/** `text` with its CSS escapes resolved (`\\75 rl(` is `url(`), lower
 *  case: what a fetch check reads. A custom property keeps its value as
 *  written, escapes and all, and `var()` makes a real `url()` of it later:
 *  the check must see through them (the critic's case). */
export function unescapeCss(text: string): string {
    return text
        .replace(/\\([0-9a-f]{1,6})[ \t\n\r\f]?/gi, (_, hex: string) => {
            const code = parseInt(hex, 16)
            return code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff) ? '\ufffd' : String.fromCodePoint(code)
        })
        .replace(/\\([^\n])/g, '$1')
        .toLowerCase()
}

/** Whether `value`, escapes resolved, would fetch: a `url(` or a function
 *  whose strings are URLs. */
const fetches = (value: string) => {
    const plain = unescapeCss(value)
    return /url\(/.test(plain) || FETCHING.test(plain)
}

/** `url("…")` as the CSSOM writes it (always quoted). */
const URL_IN_VALUE = /url\(\s*"((?:[^"\\]|\\.)*)"\s*\)/gi

/** Whether `ref` names a file of the vault, not a place elsewhere. */
const isVaultRef = (ref: string) => !!ref && !/^[a-z][a-z0-9+.-]*:/i.test(ref) && !ref.startsWith('//') && !ref.startsWith('#')

interface Made {
    text: string
    problems: string[]
    urls: string[]
}

/**
 * `source` parsed by the browser (escapes and all: no regex over the text
 * decides what is a URL), its fetches refused or turned into the vault's
 * object URLs, and its rules nested under `scope`.
 */
async function makeSafe(source: string, scope: string, sheetPath: string, fs: VfsInterface): Promise<Made> {
    const problems: string[] = []
    const urls: string[] = []
    if (/@import\b/i.test(source)) problems.push('@import is not followed')
    const sheet = new CSSStyleSheet()
    // A constructed sheet takes no @import (it is dropped, with a console
    // warning): what is left is the sheet without them.
    sheet.replaceSync(source)

    const refused = new Set<string>()
    /** A rule's declarations as text, their fetches made safe (written
     *  out rather than set back: Firefox sets no descriptor of a
     *  `@font-face` through the CSSOM). */
    const declarations = async (style: CSSStyleDeclaration): Promise<string> => {
        const out: string[] = []
        // A shorthand using `var()` reads as empty longhands until the
        // variable is substituted: the shorthand is written instead, once
        // (`border: 3px solid var(--c)` from `border-top-width` and the rest).
        const shorthands = new Set<string>()
        const longhandOf = (property: string): string | null => {
            const parts = property.split('-')
            const candidates: string[] = []
            for (let k = parts.length - 1; k >= 1; k--) candidates.push(parts.slice(0, k).join('-'))
            if (parts.length > 2) candidates.push(`${parts[0]}-${parts[parts.length - 1]}`)
            return candidates.find((name) => style.getPropertyValue(name) !== '') ?? null
        }
        for (const longhand of [...style]) {
            let property = longhand
            let value = style.getPropertyValue(property)
            if (value === '' && !property.startsWith('--')) {
                const shorthand = longhandOf(property)
                if (!shorthand || shorthands.has(shorthand)) continue
                shorthands.add(shorthand)
                property = shorthand
                value = style.getPropertyValue(shorthand)
            }
            const important = style.getPropertyPriority(property) ? ' !important' : ''
            // Escapes resolved first: a custom property's value is as written.
            // Any escape in a value that fetches: refused whole (no part of it
            // is read as written then).
            const escapedFetch = fetches(value) && unescapeCss(value) !== value.toLowerCase()
            if (FETCHING.test(unescapeCss(value)) || escapedFetch) {
                refused.add(`${property}: ${value.slice(0, 40)}`)
                continue
            }
            if (!/url\(/i.test(value)) {
                out.push(`${property}: ${value}${important};`)
                continue
            }
            let safe = value
            let ok = true
            for (const match of value.matchAll(URL_IN_VALUE)) {
                const ref = match[1].replace(/\\(.)/g, '$1')
                if (!isVaultRef(ref)) {
                    refused.add(ref.slice(0, 60))
                    ok = false
                    break
                }
                const path = joinPath(ref.startsWith('/') ? '' : dirname(sheetPath), ref.replace(/^\//, '').split(/[?#]/)[0])
                try {
                    const url = await objectUrlFor(fs, path)
                    urls.push(url)
                    safe = safe.replace(match[0], `url("${url}")`)
                } catch {
                    problems.push(`${path} not found`)
                    ok = false
                    break
                }
            }
            // A `url()` the CSSOM did not write as quoted: not ours to read.
            if (ok && /url\(\s*[^"\s]/i.test(safe)) {
                refused.add(value.slice(0, 60))
                ok = false
            }
            if (ok) out.push(`${property}: ${safe}${important};`)
        }
        return out.join(' ')
    }

    /** `:root`, `html` and `body` as the scope itself. */
    const rooted = (selector: string) => selector.replace(/(^|[\s,>+~(])(?::root|html|body)(?=$|[\s,.:#[>+~)])/gi, '$1&')

    /** A rule as text, with what it holds, made safe. */
    const emit = async (rule: CSSRule): Promise<string> => {
        if (rule instanceof CSSStyleRule) {
            const inner = rule.cssRules ? (await Promise.all([...rule.cssRules].map(emit))).join(' ') : ''
            return `${rooted(rule.selectorText)} { ${await declarations(rule.style)} ${inner} }`
        }
        if (rule instanceof CSSFontFaceRule) return `@font-face { ${await declarations(rule.style)} }`
        if (rule instanceof CSSKeyframesRule) {
            const frames = await Promise.all([...rule.cssRules].map(async (frame) => `${(frame as CSSKeyframeRule).keyText} { ${await declarations((frame as CSSKeyframeRule).style)} }`))
            return `@keyframes ${CSS.escape(rule.name)} { ${frames.join(' ')} }`
        }
        // Declarations after a nested rule (`CSSNestedDeclarations`): made
        // safe as a rule's own.
        if ('style' in rule && !('selectorText' in rule)) return await declarations((rule as CSSRule & { style: CSSStyleDeclaration }).style)
        // @import never arrives (a constructed sheet takes none); said above.
        if (rule.constructor.name === 'CSSImportRule') return ''
        // @media, @supports, @container, @layer: their prelude, then their
        // rules made safe.
        if ('cssRules' in rule && (rule as CSSGroupingRule).cssRules) {
            const prelude = rule.cssText.slice(0, rule.cssText.indexOf('{')).trim()
            const inner = (await Promise.all([...(rule as CSSGroupingRule).cssRules].map(emit))).join(' ')
            return `${prelude} { ${inner} }`
        }
        // @namespace, @page, @property, `@layer a, b;`: kept as written but
        // never with a URL in them.
        if (fetches(rule.cssText)) {
            refused.add(rule.cssText.slice(0, 40))
            return ''
        }
        return rule.cssText
    }

    const top: string[] = []
    const scoped: string[] = []
    for (const rule of [...sheet.cssRules]) {
        // One rule the browser parsed but that cannot be written out again
        // loses itself alone.
        const text = await emit(rule).catch(() => {
            problems.push(`a rule left out: ${rule.cssText.slice(0, 40)}`)
            return ''
        })
        if (!text) continue
        const standsAtTop = rule instanceof CSSFontFaceRule || rule instanceof CSSKeyframesRule || rule.constructor.name === 'CSSPropertyRule' || rule.constructor.name === 'CSSNamespaceRule'
        ;(standsAtTop ? top : scoped).push(text)
    }
    if (refused.size) problems.push(`not fetched: ${[...refused].join(', ')}`)
    return { text: `${top.join('\n')}\n${scope} {\n${scoped.join('\n')}\n}`, problems, urls }
}

// ==============================================================================
// The extension
// ==============================================================================

export const UserCss = Extension.create<UserCssOptions, UserCssStorage>({
    name: 'userCss',

    addOptions() {
        return { subscribe: undefined }
    },

    // Usable before the editor's `onCreate` (the save dot's, made first,
    // subscribes): the methods are put in when the extension starts.
    addStorage() {
        const listeners = new Set<() => void>()
        return {
            state: () => ({ path: null, applied: false, problems: [], writes: 0, busy: false }),
            trouble: () => null,
            reload: async () => {},
            subscribe: (listener: () => void) => {
                listeners.add(listener)
                return () => listeners.delete(listener)
            },
            listeners,
        } as UserCssStorage
    },

    onCreate() {
        const editor = this.editor
        const storage = this.storage
        const id = String(++instances)
        const listeners = (storage as unknown as { listeners: Set<() => void> }).listeners
        let style: HTMLStyleElement | null = null
        let urls: string[] = []
        let shown = { path: null as string | null, text: null as string | null }
        const state: UserCssState = { path: null, applied: false, problems: [], writes: 0, busy: false }
        let reading: Promise<void> = Promise.resolve()
        let again = false

        const tell = () => listeners.forEach((listener) => listener())

        /** The root the rules are scoped to: the editor's wrapper, else the editable. */
        const root = (): HTMLElement | null => {
            try {
                return (editor.view.dom.closest('.ezco-mde') as HTMLElement | null) ?? editor.view.dom
            } catch {
                return null
            }
        }

        const takeOut = () => {
            style?.remove()
            style = null
            urls.forEach((url) => URL.revokeObjectURL(url))
            urls = []
            shown = { path: null, text: null }
            state.applied = false
        }

        /** Read the named file and put it in, if it changed. */
        const read = async () => {
            if (editor.isDestroyed) return
            const path = (settingsOf(editor)?.get('editor.css') ?? '').trim().replace(/^\//, '') || null
            const fs = persistenceOf(editor)?.options.fs as VfsInterface | undefined
            state.path = path
            if (!path || !fs) {
                if (state.applied || state.problems.length) {
                    takeOut()
                    state.problems = []
                    tell()
                }
                return
            }
            let source: string
            try {
                source = await fs.readFile(path)
            } catch {
                takeOut()
                state.problems = [`${path} not found`]
                tell()
                return
            }
            if (editor.isDestroyed) return
            // The same text from the same file: nothing to draw again.
            if (shown.path === path && shown.text === source) return
            const host = root()
            if (!host) return
            host.dataset.ezcoMdeCss = id
            const made = await makeSafe(source, `[data-ezco-mde-css="${id}"]`, path, fs).catch((error: unknown) => ({ text: '', problems: [`could not be read: ${String((error as Error)?.message ?? error)}`], urls: [] as string[] }))
            if (editor.isDestroyed) {
                made.urls.forEach((url) => URL.revokeObjectURL(url))
                return
            }
            // After the library's sheet (style-mod's, in the head): the last
            // of the head, so a rule of the same weight wins.
            if (!style) {
                style = document.createElement('style')
                style.dataset.ezcoMdeUserCss = path
                document.head.appendChild(style)
            }
            style.dataset.ezcoMdeUserCss = path
            style.textContent = made.text
            urls.forEach((url) => URL.revokeObjectURL(url))
            urls = made.urls
            shown = { path, text: source }
            state.applied = true
            state.problems = made.problems
            state.writes++
            tell()
        }

        /** One read at a time; a change during it reads once more after. */
        const reload = (): Promise<void> => {
            if (state.busy) {
                again = true
                return reading
            }
            state.busy = true
            reading = (async () => {
                try {
                    do {
                        again = false
                        await read()
                    } while (again && !editor.isDestroyed)
                } finally {
                    state.busy = false
                }
            })()
            return reading
        }

        storage.state = () => ({ ...state, problems: [...state.problems] })
        storage.trouble = () => (state.problems.length ? `Style sheet ${state.path}: ${state.problems.join('; ')}` : null)
        storage.reload = reload

        // The setting (a file, the toolbar), the vault (a write by anyone,
        // the editor's own code view included), and the file's own saves.
        const settings = settingsOf(editor)
        const offSettings = settings?.subscribe(() => void reload())
        const offVault = this.options.subscribe?.(() => void reload())
        const offFile = persistenceOf(editor)?.subscribe(() => void reload())
        void settings?.ready.then(() => reload())
        ;(storage as unknown as { stop: () => void }).stop = () => {
            offSettings?.()
            offVault?.()
            offFile?.()
            takeOut()
            const host = root()
            if (host?.dataset.ezcoMdeCss === id) delete host.dataset.ezcoMdeCss
        }
    },

    onDestroy() {
        ;(this.storage as unknown as { stop?: () => void }).stop?.()
    },
})
