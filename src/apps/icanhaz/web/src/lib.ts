// SPDX-License-Identifier: AGPL-3.0-only
// Public library surface for @joinezco/icanhaz-web.

export { createBundle, openBundle, encodeBundle, decodeBundle, certificateRoot } from "./share";
export type { Bundle, Share, OpenedBundle, CertificateRoot } from "./share";

// What a client of the daemon is built from: the transport and its
// pairing, the broker's typed request, and the three functions over a
// grant, each in this package's own types. One client, whoever carries
// its bytes. (Adapters to a consumer's interfaces live with the consumer.)
export { connect, Failed, NoReply, Refused, Unreachable, WebSocketTransport } from "./wrpc";
export type { ConnectOptions, Duplex, Transport } from "./wrpc";
export { requestScoped as brokerRequestScoped, certify as brokerCertify, identity as brokerIdentity } from "./generated/broker";
export type { CapabilityKind, Denied } from "./generated/broker";
export { filesystemAlive, wrpcFilesystem } from "./vfs";
export { openTerminal } from "./terminal";
export type { TerminalSession } from "./terminal";
export { openModel } from "./inference";
export type { Model, ModelEvent, ModelMessage, ModelOptions, ModelRequest } from "./inference";
export { workspaceRoot } from "./workspace";
