// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The platform's own host: what a shell already has, presented as one
 * host (sdk.md, "The browser implementations").
 *
 * The implementations stay where they are: a browser's store in
 * `@joinezco/storage`, a native shell's disk and PTY in that shell. They
 * are taken in by composition: a shell hands them over here, and from
 * then on they are chosen or passed over as a whole, like a daemon.
 */
import type { EditorHost, Inference, TerminalHost } from '@joinezco/markdown-editor'
import type { VfsInterface } from '@joinezco/storage'

export interface PlatformParts {
    /** "This computer", "This browser". */
    label: string
    detail?: string
    fs: VfsInterface
    terminal?: TerminalHost
    inference?: Inference
}

export function platformHost(parts: PlatformParts): EditorHost {
    return { label: parts.label, detail: parts.detail, fs: parts.fs, terminal: parts.terminal, inference: parts.inference }
}
