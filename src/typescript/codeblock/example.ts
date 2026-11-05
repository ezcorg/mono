// SPDX-License-Identifier: AGPL-3.0-only
import { createCodeblock } from "./src/editor";
import { browserVfs } from "@joinezco/storage/browser";
import { deferredVfs } from "@joinezco/storage";
import { showToolbarProgress } from "./src/panels/toolbar";
import { Vault } from "@joinezco/vault";

// Lazy loaders for TypeScript lib .d.ts files (Vite resolves these at build time)
const tsLibLoaders = import.meta.glob<string>(
    './node_modules/typescript/lib/lib.*.d.ts',
    { query: '?raw', import: 'default' }
);

const resolveLib = async (name: string): Promise<string> => {
    const key = `./node_modules/typescript/lib/lib.${name}.d.ts`;
    const loader = tsLibLoaders[key];
    if (!loader) throw new Error(`TypeScript lib not found: ${name}`);
    return loader();
};

// The same filesystem the editors run on: the origin's OPFS through storage's workers (in memory where OPFS is missing).
// Files persist across visits; the first one gets a file to look at.
// `?snapshot=<url>` restores a snapshot into it as it opens (`takeSnapshot`'s format): the code block is made at
// once over a filesystem not open yet (`deferredVfs`), and its toolbar says how far the restore has come.
const snapshot = new URLSearchParams(location.search).get('snapshot') ?? undefined;
let view: ReturnType<typeof createCodeblock> | null = null;
let progress: { done: number; total: number } | null = null;
// A snapshot that cannot be read (a wrong URL, a file that is not one) is said in the toolbar's line, in the danger
// colour, and the vault opens without it: the restore ends either way.
let failed: string | null = null;
const opening = (async () => {
    const onProgress = ({ done, total }: { done: number; total: number }) => {
        progress = { done, total };
        if (view) showToolbarProgress(view, progress);
    };
    const store = await browserVfs('codeblock-example', { snapshot, onProgress }).catch((error) => {
        if (!snapshot) throw error;
        console.warn('The snapshot could not be read:', error);
        failed = `The snapshot could not be read: ${String((error as Error)?.message ?? error)}`;
        return browserVfs('codeblock-example');
    });
    if (!(await store.exists('example.ts'))) await store.writeFile('example.ts', 'export const hello = (name: string) => `hello, ${name}`;\n');
    return store;
})();
const vault = new Vault(deferredVfs(opening));
const { fs, search, files } = vault;

const parent = document.getElementById('editor') as HTMLDivElement;
// On `window` for the e2e suite, which awaits the view's file lifecycle.
view = (window as any).__view = createCodeblock({
    parent, fs, filepath: 'example.ts', language: 'ts', toolbar: true, search, files, cwd: '/',
    settings: { agentUrl: 'http://localhost:3141' },
    typescript: { resolveLib },
});
if (progress) showToolbarProgress(view, progress);
void opening.catch(() => {}).finally(() => view && showToolbarProgress(view, failed ? { error: failed } : null));
