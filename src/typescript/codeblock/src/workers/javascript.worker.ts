// SPDX-License-Identifier: AGPL-3.0-only
/**
 * TypeScript/JavaScript language server, in a dedicated Worker.
 *
 * One worker is one server: the page starts it for the first TypeScript
 * file and terminates it when the last is gone (`utils/lsp.ts`, "The
 * built-in server's lifetime"). The server is given a port to its
 * editor's filesystem (`vfsPort`), reached with `remoteVfs`.
 */

import * as Comlink from 'comlink';
import { remoteVfs } from '@joinezco/storage';
import { createLanguageServer } from '../lsps/typescript';
import { createConnection } from 'vscode-languageserver/browser';
import { BrowserMessageReader, BrowserMessageWriter } from '@volar/language-server/browser';

const factory = async (config: { fsPort: MessagePort; libFiles?: Record<string, string> }) => {
    const { port1: lspPort, port2: clientLspPort } = new MessageChannel();
    lspPort.start();

    const reader = new BrowserMessageReader(lspPort);
    const writer = new BrowserMessageWriter(lspPort);
    const connection = createConnection(reader, writer);
    connection.listen();

    const { fsPort, libFiles } = config;
    const fs = remoteVfs(fsPort);
    await createLanguageServer({ fs, connection, libFiles });
    return Comlink.transfer(clientLspPort, [clientLspPort]);
};

Comlink.expose({ createLanguageServer: factory });
