// SPDX-License-Identifier: AGPL-3.0-only
/**
 * `@joinezco/icanhaz-sdk`: one host for the markdown editor
 * (docs/agent-2026-11-13/sdk.md).
 *
 * A shell (a page, a native window) calls `chooseHost` once at start with
 * its platform's own host and a link to a daemon, and gives the editor the
 * one `EditorHost` that comes back (`createEditor({ host })`). The editor
 * takes its files, terminals and model from it and refuses a mix.
 */
export { editorInference, icanhazTerminal } from './adapters'
export { chooseHost, type ChooseOptions, type Chosen, type Why } from './choose'
export { isHostChoice, memoryChoice, storedChoice, type ChoiceStore, type HostChoice } from './choice'
export { daemonHost, overTransport, type DaemonFunctions, type DaemonHostOptions } from './daemon-host'
export { asHostError, HostError, type DaemonLink, type GrantKind, type Outcome, type Probe } from './link'
export { DEFAULT_WS, denied, isLoopbackWs, pageLink, type PageLinkOptions } from './page'
export { certificateProves, shortIdentity, type DaemonPin } from './pin'
export { platformHost, type PlatformParts } from './platform'
export { relayTransport, type RelayPipe, type RelayStream } from './relay'
export { hostScreen } from './screen'
