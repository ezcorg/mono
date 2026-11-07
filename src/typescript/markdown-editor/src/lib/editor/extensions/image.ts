// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Images: `![alt](path "title")`, an inline node as in Markdown. A URL shows
 * as itself; a path is a file in the vault, read as bytes through the
 * `VfsInterface` (relative to the note, as the Markdown means it) and shown
 * through an object URL, so the same note renders from OPFS, the host disk
 * or a daemon. Obsidian's size suffix in the alt text (`![a|200](p.png)`)
 * sizes the image and is kept as written.
 *
 * Pasting or dropping an image stores it in the vault, as bytes, under the
 * attachments folder (named for the file and its content, so the same image
 * pasted twice is one file) and links it from the note by a relative path.
 */
import { Editor, Node, mergeAttributes } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'
import { Plugin, PluginKey, Selection } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { basename, dirname, extname, joinPath, relativePath } from '@joinezco/storage'
import { decodeDestination, encodeDestination } from '@joinezco/vault'
import type { MarkdownNodeSpec } from 'tiptap-markdown'
import { setupOnce } from './markdown-it'
import { IMAGE_EXTENSIONS, altOf, isUrl, mediaKindOf, objectUrlFor, pdfUrlFor, resolveAsset, sizeOf, vaultOf } from './assets'
import { matchProvider } from './embed-providers'
import { configuredProviders, mediaElement, mediaShown, playerCard, providersOf, quietCard, type PlayerCard } from './rich-embeds'
import { settingsOf } from '../settings'

export interface ImageOptions {
    /** The vault folder pasted and dropped images are stored in; `false`
     *  leaves pasting images to the browser. */
    attachments: string | false
}

const EXTENSION_OF_TYPE: Record<string, string> = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/gif': 'gif',
    'image/webp': 'webp',
    'image/avif': 'avif',
    'image/svg+xml': 'svg',
    'image/bmp': 'bmp',
}

/** A name for a stored attachment: the file's own name (or "pasted"), made
 *  safe, and the start of its content hash, so equal bytes share a name. */
async function attachmentName(file: File, bytes: Uint8Array): Promise<string> {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource))
    const hash = [...digest.slice(0, 4)].map((b) => b.toString(16).padStart(2, '0')).join('')
    const ext = extname(file.name) || EXTENSION_OF_TYPE[file.type] || 'bin'
    const stem = (file.name ? basename(file.name).replace(/\.[^.]*$/, '') : '')
        .normalize('NFKD')
        .replace(/[^\w.-]+/g, '-')
        .replace(/^-+|-+$/g, '')
    return `${stem || 'pasted'}-${hash}.${ext}`
}

type Pending = { add: { id: object; pos: number } } | { remove: object }

/** Where images still being stored will go: a placeholder each, mapped
 *  through every edit made meanwhile. */
const pendingKey = new PluginKey<DecorationSet>('imagePending')

const pendingPlugin = () =>
    new Plugin<DecorationSet>({
        key: pendingKey,
        state: {
            init: () => DecorationSet.empty,
            apply(tr, set) {
                set = set.map(tr.mapping, tr.doc)
                const meta = tr.getMeta(pendingKey) as Pending | undefined
                if (meta && 'add' in meta) {
                    const dom = document.createElement('span')
                    dom.className = 'ezco-mde-image-pending'
                    set = set.add(tr.doc, [Decoration.widget(meta.add.pos, dom, { id: meta.add.id })])
                } else if (meta) {
                    set = set.remove(set.find(undefined, undefined, (spec) => spec.id === meta.remove))
                }
                return set
            },
        },
        props: {
            decorations: (state) => pendingKey.getState(state),
        },
    })

/** Store image files in the vault and insert them at `pos`, or wherever the
 *  edits made while they were stored have moved it. */
async function attach(editor: Editor, files: File[], pos: number, folder: string): Promise<void> {
    const { fs, path: note } = vaultOf(editor)
    if (!fs) return
    const id = {}
    const tracked = !!pendingKey.getState(editor.state)
    if (tracked) editor.view.dispatch(editor.state.tr.setMeta(pendingKey, { add: { id, pos } } satisfies Pending))
    const nodes: PMNode[] = []
    for (const file of files) {
        const bytes = new Uint8Array(await file.arrayBuffer())
        const target = joinPath(folder, await attachmentName(file, bytes))
        if (!(await fs.exists(target))) {
            const parent = dirname(target)
            if (parent && !(await fs.exists(parent))) await fs.mkdir(parent, { recursive: true })
            await fs.writeBytes(target, bytes)
        }
        const src = encodeDestination(relativePath(note ? dirname(note) : '', target))
        nodes.push(editor.schema.nodes.image.create({ src, alt: basename(file.name || target).replace(/\.[^.]*$/, '') }))
    }
    // Another note opened meanwhile (or the editor gone): the bytes are
    // stored, but nothing is put into a note the paste was not made in.
    if (editor.isDestroyed || vaultOf(editor).path !== note) return
    const tr = editor.state.tr
    let at = pos
    if (tracked) {
        const [placeholder] = pendingKey.getState(editor.state)!.find(undefined, undefined, (spec) => spec.id === id)
        tr.setMeta(pendingKey, { remove: id } satisfies Pending)
        // Deleted with the text around it: the images go where the caret is.
        at = placeholder ? placeholder.from : editor.state.selection.from
    }
    if (!nodes.length) return void editor.view.dispatch(tr)
    at = Math.min(at, tr.doc.content.size)
    for (const node of nodes) {
        tr.insert(at, node)
        at += node.nodeSize
    }
    editor.view.dispatch(tr.scrollIntoView())
}

const imageFiles = (list: FileList | null | undefined): File[] =>
    [...(list ?? [])].filter((f) => f.type.startsWith('image/') || IMAGE_EXTENSIONS.has(extname(f.name)))

const ANGLED = '\uE000'

/**
 * markdown-it normalizes a destination (`<my pic.png>` becomes `my%20pic.png`),
 * so how it was written is gone before the editor sees it. Its destination
 * parser is wrapped to mark one written in angle brackets with a private-use
 * character that survives normalization; a core rule takes the mark off and
 * notes it on the image (`data-angled`), so it is written back the same way.
 */
const rememberAngledDestinations = (markdownit: any) => setupOnce(markdownit, 'angledDestinations', () => {
    const parse = markdownit.helpers.parseLinkDestination
    markdownit.helpers.parseLinkDestination = (str: string, start: number, max: number) => {
        const result = parse(str, start, max)
        if (result.ok && str.charCodeAt(start) === 0x3c /* < */) result.str = ANGLED + result.str
        return result
    }
    const marker = markdownit.normalizeLink(ANGLED)
    const unmark = (token: any, attr: string) => {
        const value = token.attrGet(attr)
        if (typeof value !== 'string' || !value.startsWith(marker)) return false
        token.attrSet(attr, value.slice(marker.length))
        return true
    }
    markdownit.core.ruler.after('inline', 'ezco_angled_destinations', (state: any) => {
        const visit = (tokens: any[]) => {
            for (const token of tokens) {
                if (token.type === 'image' && unmark(token, 'src')) token.attrSet('data-angled', '')
                else if (token.type === 'link_open') unmark(token, 'href')
                if (token.children) visit(token.children)
            }
        }
        visit(state.tokens)
    })
})

export const Image = Node.create<ImageOptions>({
    name: 'image',
    group: 'inline',
    inline: true,
    atom: true,
    draggable: true,

    addOptions() {
        return { attachments: 'attachments' }
    },

    addAttributes() {
        return {
            src: { default: '' },
            alt: { default: null },
            title: { default: null },
            /** The destination was written in angle brackets (`![a](<my pic.png>)`). */
            angled: { default: false, rendered: false },
        }
    },

    parseHTML() {
        return [
            {
                tag: 'img[src]',
                getAttrs: (el) => ({
                    src: (el as HTMLElement).getAttribute('src') ?? '',
                    alt: (el as HTMLElement).getAttribute('alt'),
                    title: (el as HTMLElement).getAttribute('title'),
                    angled: (el as HTMLElement).hasAttribute('data-angled'),
                }),
            },
        ]
    },

    renderHTML({ HTMLAttributes }) {
        return ['img', mergeAttributes(HTMLAttributes)]
    },

    // Its alt text is what a reader of the text would read.
    extendNodeSchema(extension) {
        return extension.name === 'image' ? { leafText: (node: PMNode) => altOf(node.attrs.alt) } : {}
    },

    addStorage() {
        return {
            markdown: {
                serialize(state: any, node: PMNode) {
                    const raw = String(node.attrs.src ?? '')
                    // Written as it was: in angle brackets (spaces as spaces), or
                    // encoded with its parentheses escaped.
                    const src = node.attrs.angled ? `<${decodeDestination(raw).replace(/[<>]/g, '\\$&')}>` : raw.replace(/[()]/g, '\\$&')
                    const title = node.attrs.title ? ` "${String(node.attrs.title).replace(/"/g, '\\"')}"` : ''
                    // In a table a bare pipe would end the cell (`![pic|200](…)`).
                    const alt = state.esc(node.attrs.alt ?? '')
                    state.write(`![${state.inTable ? alt.replace(/(?<!\\)\|/g, '\\|') : alt}](${src}${title})`)
                },
                parse: { setup: rememberAngledDestinations },
            } as MarkdownNodeSpec,
        }
    },

    addNodeView() {
        const editor = this.editor
        return ({ node, getPos }) => {
            let current = node
            const dom = document.createElement('span')
            dom.className = 'ezco-mde-image'
            dom.contentEditable = 'false'
            const img = document.createElement('img')
            img.draggable = false
            dom.append(img)
            let url: string | null = null
            let token = 0
            /** A provider's card, when the image is a player (`![](https://youtu.be/…)`). */
            let player: PlayerCard | null = null
            const release = () => {
                if (url) URL.revokeObjectURL(url)
                url = null
            }
            /** What the node shows: the image, or (for a video, a track, a
             *  PDF, a provider's URL) something in its place. */
            const showing = (el: HTMLElement, kind: string) => {
                player?.destroy()
                player = null
                dom.dataset.kind = kind
                dom.replaceChildren(el)
            }
            const leave = (direction: 'up' | 'down') => {
                const pos = getPos()
                if (pos === undefined) return
                const { doc } = editor.state
                const at = direction === 'up' ? pos : pos + current.nodeSize
                editor.view.dispatch(editor.state.tr.setSelection(Selection.near(doc.resolve(at), direction === 'up' ? -1 : 1)).scrollIntoView())
                editor.view.focus()
            }
            const render = async () => {
                const mine = ++token
                const src = String(current.attrs.src ?? '')
                const { width, height } = sizeOf(current.attrs.alt)
                const alt = altOf(current.attrs.alt)
                dom.classList.remove('is-missing')
                dom.removeAttribute('data-missing')
                if (src && isUrl(src)) {
                    // A provider's URL is its card, never an `<img>` (which
                    // would ask the provider for the page as an image).
                    const found = matchProvider(configuredProviders(editor), src)
                    const known = matchProvider(providersOf(editor), src)
                    if (known) {
                        release()
                        const card = playerCard(known.provider, alt ? { ...known.match, title: known.match.title ?? alt } : known.match, leave)
                        showing(card.dom, 'player')
                        player = card
                        return
                    }
                    const kind = mediaKindOf(src)
                    if (found || (kind && !mediaShown(editor))) {
                        release()
                        showing(quietCard(alt || src, src), 'link')
                        return
                    }
                    if (kind) {
                        release()
                        showing(mediaElement(kind, src, { width, height, title: alt, remote: true }), kind)
                        return
                    }
                }
                if (!src || isUrl(src)) {
                    release()
                    if (dom.firstChild !== img) showing(img, 'image')
                    img.alt = alt
                    img.title = current.attrs.title ?? ''
                    img.style.width = width ? `${width}px` : ''
                    img.style.height = height ? `${height}px` : ''
                    img.src = src
                    return
                }
                const { fs } = vaultOf(editor)
                const resolution = await resolveAsset(editor, src, 'markdown')
                if (mine !== token) return
                const kind = mediaKindOf(resolution?.path ?? src)
                if (!fs || !resolution?.exists) {
                    release()
                    if (dom.firstChild !== img) showing(img, 'image')
                    img.removeAttribute('src')
                    dom.classList.add('is-missing')
                    dom.setAttribute('data-missing', resolution?.path ?? src)
                    return
                }
                if (kind && !mediaShown(editor)) {
                    release()
                    showing(quietCard(basename(resolution.path), resolution.path), 'file')
                    return
                }
                try {
                    const next = await (kind === 'pdf' ? pdfUrlFor(fs, resolution.path) : objectUrlFor(fs, resolution.path))
                    if (mine !== token) {
                        URL.revokeObjectURL(next)
                        return
                    }
                    release()
                    url = next
                    if (kind) {
                        showing(mediaElement(kind, next, { width, height, title: alt || basename(resolution.path) }), kind)
                        return
                    }
                    if (dom.firstChild !== img) showing(img, 'image')
                    dom.classList.remove('is-missing')
                    dom.removeAttribute('data-missing')
                    img.alt = alt
                    img.title = current.attrs.title ?? ''
                    img.style.width = width ? `${width}px` : ''
                    img.style.height = height ? `${height}px` : ''
                    img.src = next
                } catch {
                    dom.classList.add('is-missing')
                    dom.setAttribute('data-missing', resolution.path)
                }
            }
            void render()
            // A picture not there yet is looked for again when what links
            // resolve to changes (on a joiner, a file the share's owner
            // covered arriving: m5-share-coverage.md); one shown is left
            // alone (a playing video would restart).
            const wikilink = (editor.storage as unknown as { wikilink?: { onResolutionsChanged?: (f: () => void) => () => void } }).wikilink
            const offResolutions = wikilink?.onResolutionsChanged?.(() => {
                if (dom.classList.contains('is-missing')) void render()
            }) ?? (() => {})
            // A reader's choice (`embeds.*`) shows the node again.
            // Only when one of them changed: anything else would restart a
            // playing video.
            const choices = () => `${providersOf(editor).length > 0} ${mediaShown(editor)}`
            let chosen = choices()
            const off = settingsOf(editor)?.subscribe(() => {
                if (choices() === chosen) return
                chosen = choices()
                void render()
            }) ?? (() => {})
            return {
                dom,
                update(next) {
                    if (next.type !== current.type) return false
                    const changed = next.attrs.src !== current.attrs.src || next.attrs.alt !== current.attrs.alt || next.attrs.title !== current.attrs.title
                    current = next
                    if (changed) void render()
                    return true
                },
                // The player and the media controls take their own events.
                stopEvent: (e) => !!(e.target as HTMLElement).closest?.('.ezco-mde-player, .ezco-mde-media') && e.type !== 'dragstart',
                destroy() {
                    token++
                    release()
                    player?.destroy()
                    off()
                    offResolutions()
                },
            }
        }
    },

    addProseMirrorPlugins() {
        const folder = this.options.attachments
        if (folder === false) return []
        const editor = this.editor
        return [
            pendingPlugin(),
            new Plugin({
                key: new PluginKey('imageAttachments'),
                props: {
                    handlePaste(view, event) {
                        const files = imageFiles(event.clipboardData?.files)
                        if (!files.length || !vaultOf(editor).fs) return false
                        event.preventDefault()
                        void attach(editor, files, view.state.selection.from, folder)
                        return true
                    },
                    handleDrop(view, event) {
                        const files = imageFiles((event as DragEvent).dataTransfer?.files)
                        if (!files.length || !vaultOf(editor).fs) return false
                        event.preventDefault()
                        const at = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos ?? view.state.selection.from
                        void attach(editor, files, at, folder)
                        return true
                    },
                },
            }),
        ]
    },
})

export { attach as attachImages }
