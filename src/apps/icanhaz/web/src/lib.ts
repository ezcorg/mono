// Public library surface for @joinezco/icanhaz-web.

// The terminal block is the editor's (`terminal` option); this is its
// handle factory over the daemon.
export { icanhazTerminal } from "./terminal-host";
export type { TerminalHandle } from "./terminal";

export { createBundle, openBundle, encodeBundle, decodeBundle, certificateRoot } from "./share";
export type { Bundle, Share, OpenedBundle, CertificateRoot } from "./share";
