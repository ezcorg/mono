// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Files a note shows rather than links: images and other attachments,
 * reached through the vault's `VfsInterface` as bytes (a vault path is not
 * a URL a browser can fetch) and shown through object URLs.
 */
import type { Editor } from '@tiptap/core'
import { dirname, extname, joinPath, type VfsInterface } from '@joinezco/storage'
import { decodeDestination, type LinkResolution, type LinkSyntax } from '@joinezco/vault'
import type { WikilinkStorage } from './wikilink'
import { openNotePath, persistenceOf } from './filesystem'

const MIME: Record<string, string> = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    avif: 'image/avif',
    svg: 'image/svg+xml',
    bmp: 'image/bmp',
    ico: 'image/x-icon',
    pdf: 'application/pdf',
    mp4: 'video/mp4',
    m4v: 'video/mp4',
    mov: 'video/quicktime',
    webm: 'video/webm',
    ogv: 'video/ogg',
    mp3: 'audio/mpeg',
    m4a: 'audio/mp4',
    aac: 'audio/aac',
    wav: 'audio/wav',
    ogg: 'audio/ogg',
    oga: 'audio/ogg',
    opus: 'audio/ogg',
    flac: 'audio/flac',
}

export const IMAGE_EXTENSIONS: ReadonlySet<string> = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'svg', 'bmp', 'ico'])

/** Files a note plays or shows in a frame rather than as an image. */
export const VIDEO_EXTENSIONS: ReadonlySet<string> = new Set(['mp4', 'm4v', 'mov', 'webm', 'ogv'])
export const AUDIO_EXTENSIONS: ReadonlySet<string> = new Set(['mp3', 'm4a', 'aac', 'wav', 'ogg', 'oga', 'opus', 'flac'])

export type MediaKind = 'video' | 'audio' | 'pdf'

/** What a path or URL shows as, by its extension (a URL's query and
 *  fragment aside); null for anything else (an image, a note). */
export function mediaKindOf(path: string): MediaKind | null {
    const ext = extname(path.replace(/[?#].*$/, '')).toLowerCase()
    if (VIDEO_EXTENSIONS.has(ext)) return 'video'
    if (AUDIO_EXTENSIONS.has(ext)) return 'audio'
    return ext === 'pdf' ? 'pdf' : null
}

export function mimeOf(path: string): string {
    return MIME[extname(path)] ?? 'application/octet-stream'
}

/** A URL the browser can load as it is (not a vault path). */
export function isUrl(src: string): boolean {
    return /^[a-z][a-z0-9+.-]*:/i.test(src) || src.startsWith('//')
}

/** The open note's vault path, and the vault. */
export function vaultOf(editor: Editor): { fs?: VfsInterface; path: string | null } {
    return { fs: persistenceOf(editor)?.options.fs, path: openNotePath(editor) }
}

/**
 * Where a target written in the open note leads: through the host's
 * resolver when there is one (so the editor and the index agree), else as a
 * path from the note.
 */
export async function resolveAsset(editor: Editor, target: string, syntax: LinkSyntax): Promise<LinkResolution | null> {
    const wikilink = (editor.storage as any).wikilink as WikilinkStorage | undefined
    const resolved = await wikilink?.resolveTarget(target, syntax)
    if (resolved !== undefined) return resolved
    const { fs, path: from } = vaultOf(editor)
    const decoded = syntax === 'markdown' ? decodeDestination(target) : target
    const path = joinPath(decoded.startsWith('/') || !from ? '' : dirname(from), decoded)
    if (!path) return null
    return { path, exists: fs ? await fs.exists(path) : false }
}

/** An object URL for a vault file's bytes; revoke it when done. */
export async function objectUrlFor(fs: VfsInterface, path: string): Promise<string> {
    const bytes = await fs.readBytes(path)
    return URL.createObjectURL(new Blob([bytes as BlobPart], { type: mimeOf(path) }))
}

/** The largest PDF shown from a `data:` URL: Chromium refuses a frame's
 *  URL past 2 MB, and base64 is a third longer than the bytes. */
const DATA_URL_PDF_LIMIT = 1.4 * 1024 * 1024

/**
 * A URL a frame shows a vault PDF from: a `data:` URL, whose document has
 * an opaque origin (whatever the bytes are, the frame cannot reach the
 * note), for a file that fits one; a same-origin object URL typed
 * `application/pdf` past that. Revoke it when done (`revokeObjectURL` on a
 * `data:` URL does nothing).
 */
export async function pdfUrlFor(fs: VfsInterface, path: string): Promise<string> {
    const bytes = await fs.readBytes(path)
    const blob = new Blob([bytes as BlobPart], { type: 'application/pdf' })
    if (bytes.byteLength > DATA_URL_PDF_LIMIT) return URL.createObjectURL(blob)
    return await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result))
        reader.onerror = () => reject(reader.error)
        reader.readAsDataURL(blob)
    })
}

/** Obsidian's size suffix on alt text (`![pic|200](a.png)`, `|200x100`);
 *  for an embed, pass its alias with a leading `|`. */
export function sizeOf(text: string | null | undefined): { width?: number; height?: number } {
    const m = /\|\s*(\d+)(?:\s*x\s*(\d+))?\s*$/.exec(text ?? '')
    if (!m) return {}
    return { width: Number(m[1]), height: m[2] ? Number(m[2]) : undefined }
}

/** The alt text without a size suffix. */
export function altOf(text: string | null | undefined): string {
    return (text ?? '').replace(/\|\s*\d+(?:\s*x\s*\d+)?\s*$/, '')
}
