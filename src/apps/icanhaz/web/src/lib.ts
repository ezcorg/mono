// SPDX-License-Identifier: AGPL-3.0-only
// Public library surface for @joinezco/icanhaz-web.

// The terminal block is the editor's (`terminal` option); this is its
// handle factory over the daemon.
export { icanhazTerminal } from "./terminal-host";
export type { TerminalHandle } from "./terminal";

export { createBundle, openBundle, encodeBundle, decodeBundle, certificateRoot } from "./share";
export type { Bundle, Share, OpenedBundle, CertificateRoot } from "./share";

// What a host of the editor is built from (`@joinezco/icanhaz-sdk`): the
// transport and its pairing, the broker's typed request, and the three
// functions over a grant. One client, whoever carries its bytes.
export { connect, Failed, NoReply, Refused, Unreachable, WebSocketTransport } from "./wrpc";
export type { ConnectOptions, Duplex, Transport } from "./wrpc";
export { requestScoped as brokerRequestScoped } from "./generated/broker";
export type { CapabilityKind, Denied } from "./generated/broker";
export { filesystemAlive, wrpcFilesystem } from "./vfs";
export { openTerminal } from "./terminal";
export { editorInference } from "./inference";
export { workspaceRoot } from "./workspace";
