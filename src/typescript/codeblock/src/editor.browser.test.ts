// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it, vi } from 'vitest';
import { undo } from '@codemirror/commands';
import type { EditorView } from '@codemirror/view';
import { deferredVfs, memoryVfs, type VfsInterface } from '@joinezco/storage';
import { Vault } from '@joinezco/vault';
import { opfsBucket, opfsVfs, removeOpfsBucket } from '@joinezco/storage/browser';
import { LSP, languageServers, setLanguageServerStopDelay } from './utils/lsp';
import { closeFile, createCodeblock, currentFileField, onFileEvent, openFileEffect, persistFile, whenFileLoaded, type FileEvent } from './editor';
// After the editor: toolbar.ts and editor.ts import each other.
import { showToolbarProgress } from './panels/toolbar';

const views: EditorView[] = [];
afterEach(() => {
    for (const view of views) {
        view.destroy();
        view.dom.remove();
    }
    views.length = 0;
});

function mount(fs: VfsInterface, filepath?: string, toolbar = false, vault?: Vault): EditorView {
    const parent = document.createElement('div');
    document.body.append(parent);
    const view = createCodeblock({ parent, fs, filepath, toolbar, search: vault?.search, files: vault?.files });
    views.push(view);
    return view;
}

const open = (view: EditorView, path: string) => view.dispatch({ effects: openFileEffect.of({ path }) });

const loaded = (view: EditorView, path: string) => whenFileLoaded(view, path);

/** Past the autosave's 500 ms debounce. */
const autosave = () => new Promise((r) => setTimeout(r, 700));

const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);

describe('Files in a code block', () => {
    it('leave an image as it is: opening it, waiting and leaving it write nothing', async () => {
        const fs = memoryVfs({ 'pic.png': PNG, 'a.txt': 'text' });
        const view = mount(fs, 'a.txt');
        await loaded(view, 'a.txt');
        open(view, 'pic.png');
        await loaded(view, 'pic.png');
        expect(view.state.readOnly).toBe(true);
        await autosave();
        expect([...(await fs.readBytes('pic.png'))]).toEqual([...PNG]);
        open(view, 'a.txt');
        await loaded(view, 'a.txt');
        expect(view.state.readOnly).toBe(false);
        await autosave();
        expect([...(await fs.readBytes('pic.png'))]).toEqual([...PNG]);
    });

    it('show the text the host has for a file that is not there, and write it only once it is edited', async () => {
        // A note brought without its files: opening it must not put them there.
        const fs = memoryVfs({});
        const parent = document.createElement('div');
        document.body.append(parent);
        const view = createCodeblock({ parent, fs, filepath: 'src/build.rs', content: 'fn main() {}', toolbar: false });
        views.push(view);
        await loaded(view, 'src/build.rs');
        await autosave();
        expect(view.state.doc.toString()).toBe('fn main() {}');
        expect(view.state.readOnly).toBe(false);
        expect(await fs.exists('src/build.rs')).toBe(false);
        view.dispatch({ changes: { from: 0, insert: '// mine\n' }, userEvent: 'input.type' });
        await until(() => fs.exists('src/build.rs'));
        expect(await fs.readFile('src/build.rs')).toBe('// mine\nfn main() {}');
    });

    it('keep an image’s bytes when it is renamed from the toolbar', async () => {
        const fs = memoryVfs({ 'pic.png': PNG });
        const view = mount(fs, 'pic.png', true);
        await loaded(view, 'pic.png');
        const input = view.dom.querySelector('.cm-toolbar-input') as HTMLInputElement;
        input.focus();
        input.value = 'moved.png';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        const command = () => [...view.dom.querySelectorAll('.cm-command-result')].find((r) => r.textContent?.includes('Rename to "moved.png"')) as HTMLElement | undefined;
        await until(() => !!command());
        command()!.click();
        await loaded(view, 'moved.png');
        expect(await fs.exists('pic.png')).toBe(false);
        expect([...(await fs.readBytes('moved.png'))]).toEqual([...PNG]);
    });

    it('are put down unsaved when deleted from the toolbar while open', async () => {
        const vault = await Vault.open(memoryVfs({ 'a.txt': 'A', 'b.txt': 'B' }), { watch: false });
        const view = mount(vault.fs, 'a.txt', true, vault);
        const events: FileEvent[] = [];
        onFileEvent(view, (event) => events.push(event));
        await loaded(view, 'a.txt');
        // An edit still inside the autosave debounce.
        view.dispatch({ changes: { from: 1, insert: '!' }, userEvent: 'input.type' });
        const input = view.dom.querySelector('.cm-toolbar-input') as HTMLInputElement;
        const key = (k: string) => input.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
        input.focus();
        input.value = 'a.txt';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        await until(() => !!view.dom.querySelector('.cm-file-result'));
        for (let i = 0; i < 5 && !view.dom.querySelector('.cm-file-result.selected'); i++) key('ArrowDown');
        key('Delete');
        key('Enter');
        await until(() => events.some((e) => e.type === 'close'));
        await autosave();
        expect(await vault.fs.exists('a.txt')).toBe(false);
        expect(view.state.field(currentFileField).path).toBeNull();
        expect(view.state.doc.toString()).toBe('');
        expect(view.state.readOnly).toBe(false);
        expect(events[events.length - 1]).toEqual({ type: 'close', path: 'a.txt' });
    });

    it('rename to another spelling of their name on a disk that ignores case', async () => {
        const store = caseInsensitive(memoryVfs({ 'plan.md': '# Plan' }));
        const vault = await Vault.open(store, { watch: false });
        const view = mount(vault.fs, 'plan.md', true, vault);
        await loaded(view, 'plan.md');
        const input = view.dom.querySelector('.cm-toolbar-input') as HTMLInputElement;
        input.focus();
        input.value = 'Plan.md';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        const command = () => [...view.dom.querySelectorAll('.cm-command-result')].find((r) => r.textContent?.includes('Rename to "Plan.md"')) as HTMLElement | undefined;
        await until(() => !!command());
        command()!.click();
        // No "exists, overwrite?": it is the same file.
        await loaded(view, 'Plan.md');
        expect(input.placeholder).not.toMatch(/Overwrite/);
        expect((await store.readDir('/')).map(([name]) => name)).toEqual(['Plan.md']);
        expect(await store.readFile('Plan.md')).toBe('# Plan');
    });

    it('act on what is typed, not an earlier keystroke’s results, when Enter comes first', async () => {
        const vault = await Vault.open(memoryVfs({ 'a.txt': 'A', 'plan.md': '# Plan' }), { watch: false });
        // The search for `plan` answers after Enter is pressed.
        const search = {
            search: async (query: string, options?: { limit?: number }) => {
                if (query === 'plan') await new Promise((r) => setTimeout(r, 300));
                return vault.search.search(query, options);
            },
        };
        const parent = document.createElement('div');
        document.body.append(parent);
        const view = createCodeblock({ parent, fs: vault.fs, filepath: 'a.txt', toolbar: true, search, files: vault.files });
        views.push(view);
        await loaded(view, 'a.txt');
        const input = view.dom.querySelector('.cm-toolbar-input') as HTMLInputElement;
        const type = (text: string) => {
            input.value = text;
            input.dispatchEvent(new Event('input', { bubbles: true }));
        };
        input.focus();
        type('x');
        await until(() => [...view.dom.querySelectorAll('.cm-command-result')].some((r) => r.textContent?.includes('"x"')));
        type('plan');
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        await loaded(view, 'plan.md');
        expect(await vault.fs.exists('x')).toBe(false);
    });

    it('clear their own files, leaving the origin’s other vaults, and stay editable', async () => {
        const other = opfsVfs(await opfsBucket('codeblock-test-other-vault'));
        await other.writeFile('keep.md', 'kept');
        const fs = memoryVfs({ 'a.txt': 'A', 'dir/b.txt': 'B' });
        const view = mount(fs, 'a.txt', true);
        await loaded(view, 'a.txt');
        const input = view.dom.querySelector('.cm-toolbar-input') as HTMLInputElement;
        input.focus();
        input.value = 'settings';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        const entry = () => [...view.dom.querySelectorAll('.cm-search-result')].find((r) => r.textContent?.includes('Clear filesystem')) as HTMLElement | undefined;
        await until(() => !!entry());
        entry()!.click();
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        await until(() => view.state.field(currentFileField).path === null);
        await until(async () => !(await fs.exists('a.txt')) && !(await fs.exists('dir/b.txt')));
        // The folders with them.
        await until(async () => (await fs.readDir('/')).length === 0);
        expect(view.state.readOnly).toBe(false);
        expect(await other.readFile('keep.md')).toBe('kept');
        await removeOpfsBucket('codeblock-test-other-vault');
    });

    it('show a file that is not text instead of editing it, and never write it', async () => {
        // A PDF's head: text, then bytes that are not UTF-8, and NULs.
        const pdf = new Uint8Array([...new TextEncoder().encode('%PDF-1.7\n'), 0xe2, 0xe3, 0xcf, 0xd3, 0, 0, 10, 0xff]);
        const fs = memoryVfs({ 'doc.pdf': pdf, 'a.txt': 'text' });
        const view = mount(fs, 'a.txt');
        await loaded(view, 'a.txt');
        open(view, 'doc.pdf');
        await loaded(view, 'doc.pdf');
        expect(view.state.readOnly).toBe(true);
        expect(view.dom.querySelector('.cm-binary-preview')?.textContent).toMatch(/doc\.pdf.*not text/);
        await autosave();
        open(view, 'a.txt');
        await loaded(view, 'a.txt');
        await autosave();
        expect([...(await fs.readBytes('doc.pdf'))]).toEqual([...pdf]);
        expect(view.dom.querySelector('.cm-binary-preview')).toBeNull();
    });

    it('are written when edited, and only then (an untouched file keeps its CRLFs)', async () => {
        const fs = memoryVfs({ 'crlf.txt': 'one\r\ntwo\r\n', 'b.txt': 'b' });
        const view = mount(fs, 'crlf.txt');
        await loaded(view, 'crlf.txt');
        open(view, 'b.txt');
        await loaded(view, 'b.txt');
        await autosave();
        expect(await fs.readFile('crlf.txt')).toBe('one\r\ntwo\r\n');
        expect(await fs.readFile('b.txt')).toBe('b');
        view.dispatch({ changes: { from: 0, insert: 'x' }, userEvent: 'input.type' });
        await autosave();
        expect(await fs.readFile('b.txt')).toBe('xb');
    });

    it('load the last file asked for when opens overlap', async () => {
        const fs = memoryVfs({ 'long.txt': 'a much longer first file', 'b.txt': 'B', 'c.txt': 'C' });
        const view = mount(fs, 'long.txt');
        await loaded(view, 'long.txt');
        open(view, 'b.txt');
        open(view, 'c.txt');
        await loaded(view, 'c.txt');
        await autosave();
        expect(view.state.doc.toString()).toBe('C');
        expect(await fs.readFile('b.txt')).toBe('B');
        expect(await fs.readFile('c.txt')).toBe('C');
    });

    it('name the file in a field that is not checked or corrected as prose', async () => {
        const view = mount(memoryVfs({ 'src/App.tsx': 'export {}' }), 'src/App.tsx', true);
        await loaded(view, 'src/App.tsx');
        const input = view.dom.querySelector('.cm-toolbar-input') as HTMLInputElement;
        expect(input.value).toBe('src/App.tsx');
        expect(input.spellcheck).toBe(false);
        expect(input.autocomplete).toBe('off');
        expect(input.getAttribute('autocapitalize')).toBe('off');
    });

    it('say when they are loaded and saved, and can be waited for', async () => {
        const fs = memoryVfs({ 'a.txt': 'A', 'b.txt': 'B' });
        const view = mount(fs, 'a.txt');
        const events: FileEvent[] = [];
        onFileEvent(view, (event) => events.push(event));
        await whenFileLoaded(view, 'a.txt');
        // Already loaded: resolves at once.
        await whenFileLoaded(view);
        open(view, 'b.txt');
        await whenFileLoaded(view, 'b.txt');
        view.dispatch({ changes: { from: 1, insert: '!' }, userEvent: 'input.type' });
        await until(() => events.some((e) => e.type === 'save'));
        expect(events).toEqual([
            { type: 'load', path: 'a.txt' },
            { type: 'load', path: 'b.txt' },
            { type: 'save', path: 'b.txt' },
        ]);
        expect(await fs.readFile('b.txt')).toBe('B!');
    });

    it('say when one cannot be opened, or saved (and keep the edits unsaved)', async () => {
        const store = memoryVfs({ 'a.txt': 'A', 'locked.txt': 'L' });
        let failWrites = true;
        const fs: VfsInterface = {
            ...store,
            readBytes: (path) => (path === 'locked.txt' ? Promise.reject(new Error('EACCES')) : store.readBytes(path)),
            writeFile: (path, data) => (failWrites ? Promise.reject(new Error('EROFS')) : store.writeFile(path, data)),
        };
        const view = mount(fs, 'a.txt');
        const events: FileEvent[] = [];
        onFileEvent(view, (event) => events.push(event));
        await loaded(view, 'a.txt');
        view.dispatch({ changes: { from: 1, insert: '!' }, userEvent: 'input.type' });
        await until(() => events.some((e) => e.type === 'error'));
        expect(events.find((e) => e.type === 'error')).toMatchObject({ path: 'a.txt', error: { message: 'EROFS' } });
        failWrites = false;
        // Still unsaved, so leaving writes it.
        open(view, 'locked.txt');
        await expect(whenFileLoaded(view, 'locked.txt')).rejects.toThrow('EACCES');
        expect(await store.readFile('a.txt')).toBe('A!');
    });

    it('save on the version they loaded, and keep their edits as a conflict copy when the file changed underneath', async () => {
        const vault = await Vault.open(memoryVfs({ 'a.txt': 'A' }), { watch: false });
        const parent = document.createElement('div');
        document.body.append(parent);
        const view = createCodeblock({ parent, fs: vault.fs, filepath: 'a.txt', toolbar: false, versions: vault.versions });
        views.push(view);
        const events: FileEvent[] = [];
        onFileEvent(view, (event) => events.push(event));
        await loaded(view, 'a.txt');

        // A save on top of the loaded version is a new version on it.
        view.dispatch({ changes: { from: 1, insert: '1' }, userEvent: 'input.type' });
        await until(() => events.some((e) => e.type === 'save'));
        const [saved, first] = await vault.versions.history('a.txt');
        expect(saved.parents).toEqual([first.id]);

        // Changed underneath (another program), then edited here.
        await vault.fs.writeFile('a.txt', 'changed elsewhere');
        view.dispatch({ changes: { from: 2, insert: '2' }, userEvent: 'input.type' });
        await until(() => events.some((e) => e.type === 'conflict'));
        const conflict = events.find((e) => e.type === 'conflict') as Extract<FileEvent, { type: 'conflict' }>;
        expect(conflict.path).toBe('a.txt');
        expect(conflict.copy).toMatch(/^a \(conflict, .+\)\.txt$/);
        expect(await vault.fs.readFile(conflict.copy)).toBe('A12');
        // The file is the other writer's, and so is the view now.
        expect(await vault.fs.readFile('a.txt')).toBe('changed elsewhere');
        await until(() => view.state.doc.toString() === 'changed elsewhere');
        // Editing on from there is a save, not another conflict.
        view.dispatch({ changes: { from: 0, insert: '3 ' }, userEvent: 'input.type' });
        await until(async () => (await vault.fs.readFile('a.txt')) === '3 changed elsewhere');
        expect(events.filter((e) => e.type === 'conflict')).toHaveLength(1);
    });

    it('read and write a hidden file through the filesystem when the log keeps no hidden path', async () => {
        // A settings file under `.settings/`: the log refuses it (`put`
        // throws), so the block goes to `fs` for it, log or not.
        const vault = await Vault.open(memoryVfs({ '.settings/theo/global.yaml': 'editor:\n  measure: 30\n' }), { watch: false });
        const parent = document.createElement('div');
        document.body.append(parent);
        const view = createCodeblock({ parent, fs: vault.fs, filepath: '.settings/theo/global.yaml', toolbar: false, versions: vault.versions });
        views.push(view);
        const events: FileEvent[] = [];
        onFileEvent(view, (event) => events.push(event));
        await loaded(view, '.settings/theo/global.yaml');
        expect(view.state.doc.toString()).toBe('editor:\n  measure: 30\n');
        view.dispatch({ changes: { from: view.state.doc.length, insert: 'frontMatter:\n  summary: count\n' }, userEvent: 'input.type' });
        await until(() => events.some((e) => e.type === 'save' || e.type === 'error'));
        expect(events.filter((e) => e.type === 'error')).toEqual([]);
        expect(await vault.fs.readFile('.settings/theo/global.yaml')).toBe('editor:\n  measure: 30\nfrontMatter:\n  summary: count\n');
        // A hidden file opened that does not exist yet is made the same way.
        open(view, '.settings/theo/devices/laptop.yaml');
        await loaded(view, '.settings/theo/devices/laptop.yaml');
        expect(await vault.fs.exists('.settings/theo/devices/laptop.yaml')).toBe(true);
        expect(events.filter((e) => e.type === 'error')).toEqual([]);
    });

    it('keep one file’s edits out of the next one’s undo', async () => {
        const fs = memoryVfs({ 'a.txt': 'A', 'b.txt': 'B' });
        const view = mount(fs, 'a.txt');
        await loaded(view, 'a.txt');
        view.dispatch({ changes: { from: 1, insert: '!' }, userEvent: 'input.type' });
        open(view, 'b.txt');
        await loaded(view, 'b.txt');
        undo(view);
        await autosave();
        expect(view.state.doc.toString()).toBe('B');
        expect(await fs.readFile('b.txt')).toBe('B');
        expect(await fs.readFile('a.txt')).toBe('A!');
    });
});

describe('Views of one path', () => {
    it('keep in step over the same filesystem, and to themselves over different ones', async () => {
        const shared = memoryVfs({ 'a.txt': 'A' });
        const other = memoryVfs({ 'a.txt': 'A' });
        const one = mount(shared, 'a.txt');
        const two = mount(shared, 'a.txt');
        const apart = mount(other, 'a.txt');
        await Promise.all([loaded(one, 'a.txt'), loaded(two, 'a.txt'), loaded(apart, 'a.txt')]);

        one.dispatch({ changes: { from: 1, insert: '!' }, userEvent: 'input.type' });
        await persistFile(one);
        expect(await shared.readFile('a.txt')).toBe('A!');
        // Its sibling shows the save; the view over the other filesystem is another file's.
        await until(() => two.state.doc.toString() === 'A!');
        expect(apart.state.doc.toString()).toBe('A');
        expect(await other.readFile('a.txt')).toBe('A');
    });

    it('take a version from a save beside them only over the same filesystem', async () => {
        const first = await Vault.open(memoryVfs({ 'a.txt': 'A' }), { watch: false });
        const second = await Vault.open(memoryVfs({ 'a.txt': 'A' }), { watch: false });
        const make = (vault: Vault) => {
            const parent = document.createElement('div');
            document.body.append(parent);
            const view = createCodeblock({ parent, fs: vault.fs, filepath: 'a.txt', toolbar: false, versions: vault.versions });
            views.push(view);
            return view;
        };
        const one = make(first);
        const apart = make(second);
        await Promise.all([loaded(one, 'a.txt'), loaded(apart, 'a.txt')]);
        const events: FileEvent[] = [];
        onFileEvent(apart, (event) => events.push(event));

        one.dispatch({ changes: { from: 1, insert: '1' }, userEvent: 'input.type' });
        await persistFile(one);
        expect(apart.state.doc.toString()).toBe('A');
        // The other vault's file was not saved on the first vault's version.
        apart.dispatch({ changes: { from: 1, insert: '2' }, userEvent: 'input.type' });
        await persistFile(apart);
        expect(events.filter((e) => e.type === 'conflict')).toEqual([]);
        expect(await second.fs.readFile('a.txt')).toBe('A2');
        expect(await first.fs.readFile('a.txt')).toBe('A1');
    });
});

describe('A write under way when the file is put down', () => {
    /** Types `a.txt` into the toolbar, selects it and asks to delete it. */
    async function deleteFromToolbar(view: EditorView, path: string) {
        const input = view.dom.querySelector('.cm-toolbar-input') as HTMLInputElement;
        const key = (k: string) => input.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
        input.focus();
        input.value = path;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        await until(() => !!view.dom.querySelector('.cm-file-result'));
        for (let i = 0; i < 5 && !view.dom.querySelector('.cm-file-result.selected'); i++) key('ArrowDown');
        key('Delete');
        key('Enter');
    }

    it('lands before the open file is deleted from the toolbar, so the file does not come back', async () => {
        const store = memoryVfs({ 'a.txt': 'A', 'b.txt': 'B' });
        const { fs, release, started } = held(store, 'writeFile');
        const vault = await Vault.open(fs, { watch: false });
        const view = mount(vault.fs, 'a.txt', true, vault);
        const events: FileEvent[] = [];
        onFileEvent(view, (event) => events.push(event));
        await loaded(view, 'a.txt');
        view.dispatch({ changes: { from: 1, insert: '!' }, userEvent: 'input.type' });
        // The autosave fired; its write is under way.
        await until(started);
        await deleteFromToolbar(view, 'a.txt');
        await until(() => events.some((e) => e.type === 'close'));
        release();
        await until(() => events.some((e) => e.type === 'save'));
        await autosave();
        expect(await store.exists('a.txt')).toBe(false);
        expect(await store.exists('b.txt')).toBe(true);
        expect(view.state.field(currentFileField).path).toBeNull();
    });

    it('lands before the files are cleared, so none comes back', async () => {
        const store = memoryVfs({ 'a.txt': 'A', 'dir/b.txt': 'B' });
        const { fs, release, started } = held(store, 'writeFile');
        const view = mount(fs, 'a.txt', true);
        const events: FileEvent[] = [];
        onFileEvent(view, (event) => events.push(event));
        await loaded(view, 'a.txt');
        view.dispatch({ changes: { from: 1, insert: '!' }, userEvent: 'input.type' });
        await until(started);
        const input = view.dom.querySelector('.cm-toolbar-input') as HTMLInputElement;
        input.focus();
        input.value = 'settings';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        const entry = () => [...view.dom.querySelectorAll('.cm-search-result')].find((r) => r.textContent?.includes('Clear filesystem')) as HTMLElement | undefined;
        await until(() => !!entry());
        entry()!.click();
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        await until(() => events.some((e) => e.type === 'close'));
        release();
        await until(() => events.some((e) => e.type === 'save'));
        await autosave();
        expect(await store.exists('a.txt')).toBe(false);
        expect(await store.exists('dir/b.txt')).toBe(false);
        expect(view.state.field(currentFileField).path).toBeNull();
    });

    it('is not an open still reading: put down before it read the file, it does not create it', async () => {
        const store = memoryVfs({ 'a.txt': 'A' });
        const { fs, release, started } = held(store, 'exists');
        const view = mount(fs, 'a.txt');
        await until(started);
        // Deleted elsewhere, and put down here, while the open still waits on the disk.
        closeFile(view);
        await store.unlink('a.txt');
        release();
        await autosave();
        expect(await store.exists('a.txt')).toBe(false);
        expect(view.state.field(currentFileField).path).toBeNull();
    });
});

/** `store` with one method held until `release` is called (`started` says
 *  whether it has been called): a write or a read that takes its time. */
function held(store: VfsInterface, method: 'writeFile' | 'exists'): { fs: VfsInterface; release: () => void; started: () => boolean } {
    let release!: () => void;
    let started = false;
    const gate = new Promise<void>((r) => (release = r));
    const fs = {
        ...store,
        [method]: async (...args: unknown[]) => {
            started = true;
            await gate;
            return (store[method] as (...a: unknown[]) => Promise<unknown>)(...args);
        },
    } as VfsInterface;
    return { fs, release: () => release(), started: () => started };
}

async function until(condition: () => boolean | Promise<boolean>, timeout = 5000): Promise<void> {
    const start = Date.now();
    while (!(await condition())) {
        if (Date.now() - start > timeout) throw new Error('timed out');
        await new Promise((r) => setTimeout(r, 10));
    }
}

/** `fs` as a disk that ignores case: a path finds an entry however it is
 *  spelled; names keep the spelling they were given. */
function caseInsensitive(fs: VfsInterface): VfsInterface {
    const spelled = async (path: string) => {
        let out = '';
        for (const segment of path.split('/').filter(Boolean)) {
            const entries = await fs.readDir(out || '/').catch(() => [] as [string, number][]);
            const found = entries.find(([name]) => name.toLowerCase() === segment.toLowerCase())?.[0] ?? segment;
            out = out ? `${out}/${found}` : found;
        }
        return out;
    };
    const at = <A extends unknown[], R>(fn: (path: string, ...rest: A) => Promise<R>) =>
        async (path: string, ...rest: A): Promise<R> => fn(await spelled(path), ...rest);
    return {
        readFile: at((p) => fs.readFile(p)),
        writeFile: at((p, d: string) => fs.writeFile(p, d)),
        readBytes: at((p) => fs.readBytes(p)),
        writeBytes: at((p, d: Uint8Array) => fs.writeBytes(p, d)),
        mkdir: at((p, o: { recursive: boolean }) => fs.mkdir(p, o)),
        readDir: at((p) => fs.readDir(p)),
        exists: at((p) => fs.exists(p)),
        stat: at((p) => fs.stat(p)),
        unlink: at((p) => fs.unlink(p)),
        async rename(oldPath, newPath) {
            const from = await spelled(oldPath);
            const to = await spelled(newPath);
            if (to !== from) return fs.rename(from, to);
            const parent = from.includes('/') ? from.slice(0, from.lastIndexOf('/') + 1) : '';
            return fs.rename(from, parent + newPath.split('/').pop());
        },
        watch: (path, options) => fs.watch(path, options),
    };
}

describe('A file’s language server', () => {
    // The server itself is not started here: `LSP.client` is replaced, so
    // what is asserted is when the block asks for it.
    const asked = () => {
        const client = vi.spyOn(LSP, 'client').mockResolvedValue(null);
        return client;
    };
    afterEach(() => vi.restoreAllMocks());

    const mountWith = (fs: VfsInterface, filepath: string, languageServer?: 'open' | 'focus') => {
        const parent = document.createElement('div');
        document.body.append(parent);
        const view = createCodeblock({ parent, fs, filepath, toolbar: true, languageServer });
        views.push(view);
        return view;
    };

    it('is asked for as soon as the file is open, by default', async () => {
        const client = asked();
        const view = mountWith(memoryVfs({ 'a.ts': 'const a = 1' }), 'a.ts');
        await loaded(view, 'a.ts');
        await expect.poll(() => client.mock.calls.length).toBe(1);
        expect(client.mock.calls[0][0]).toMatchObject({ language: 'javascript', path: 'a.ts' });
    });

    it('waits for the block’s first focus under `focus`, the code’s or the field’s, and is asked once', async () => {
        const client = asked();
        const fs = memoryVfs({ 'a.ts': 'const a = 1', 'b.ts': 'const b = 2' });
        const view = mountWith(fs, 'a.ts', 'focus');
        await loaded(view, 'a.ts');
        // Another file opened before any focus: still nothing asked. (No
        // wait needed: the block decides when the file is loaded, at once;
        // a server it starts is asked for in the same turn, as the first
        // test's would be.)
        open(view, 'b.ts');
        await loaded(view, 'b.ts');
        await Promise.resolve();
        expect(client).not.toHaveBeenCalled();
        (view.dom.querySelector('.cm-toolbar-input') as HTMLInputElement).focus();
        await expect.poll(() => client.mock.calls.length).toBe(1);
        // For the file open now, not the one put down.
        expect(client.mock.calls[0][0]).toMatchObject({ path: 'b.ts' });
        // The listener went with the first focus: a second asks nothing.
        view.contentDOM.focus();
        await Promise.resolve();
        expect(client).toHaveBeenCalledTimes(1);
    });

    it('is asked for at once under `focus` when the block already has the focus', async () => {
        const client = asked();
        const fs = memoryVfs({ 'a.ts': 'const a = 1', 'b.ts': 'const b = 2' });
        const view = mountWith(fs, 'a.ts', 'focus');
        await loaded(view, 'a.ts');
        view.contentDOM.focus();
        await expect.poll(() => client.mock.calls.length).toBe(1);
        open(view, 'b.ts');
        await expect.poll(() => client.mock.calls.length).toBe(2);
        expect(client.mock.calls[1][0]).toMatchObject({ path: 'b.ts' });
    });
});

describe('The TypeScript language server’s lifetime', () => {
    // The real server, in its worker: started by the first TypeScript
    // file, stopped (the worker terminated) when the last view showing one
    // lets go, started again by the next. Waits are on
    // `languageServers()`, the state the page holds.
    afterEach(() => {
        setLanguageServerStopDelay(5000);
        vi.restoreAllMocks();
    });

    const javascript = () => languageServers().find((s) => s.language === 'javascript') ?? null;
    const running = (views: number) => expect.poll(javascript, { timeout: 20000 }).toMatchObject({ state: 'running', views, builtIn: true });
    const stopped = () => expect.poll(javascript, { timeout: 5000 }).toBeNull();

    it('stops with its last file, and a new file starts it again', async () => {
        setLanguageServerStopDelay(0);
        const terminate = vi.spyOn(Worker.prototype, 'terminate');
        const fs = memoryVfs({ 'a.ts': 'const a: number = 1', 'b.ts': 'const b = 2', 'notes.md': '# notes' });
        const first = mount(fs, 'a.ts');
        const second = mount(fs, 'b.ts');
        await running(2);
        // Another language in one view: the other still holds the server.
        open(first, 'notes.md');
        await loaded(first, 'notes.md');
        await running(1);
        expect(terminate).not.toHaveBeenCalled();
        // The last view destroyed: the worker goes.
        second.destroy();
        await stopped();
        expect(terminate).toHaveBeenCalledTimes(1);
        // A TypeScript file again: a new server, in a new worker.
        open(first, 'a.ts');
        await running(1);
        first.destroy();
        await stopped();
        expect(terminate).toHaveBeenCalledTimes(2);
    }, 60000);

    it('serves a worker-served store from this thread, never by a direct port the stop could not hang up', async () => {
        // The demo's vault (OPFS, in the storage worker) has `connect`: a
        // port straight to it, whose far end would never hear the server's
        // worker go. The server must read through this thread instead.
        setLanguageServerStopDelay(0);
        const store = memoryVfs({ 'a.ts': 'const a = 1' });
        const connect = vi.fn(async () => new MessageChannel().port1);
        const fs: VfsInterface = { ...store, readFile: (p) => store.readFile(p), readBytes: (p) => store.readBytes(p), writeFile: (p, d) => store.writeFile(p, d), readDir: (p) => store.readDir(p), exists: (p) => store.exists(p), stat: (p) => store.stat(p), watch: (p, o) => store.watch(p, o), connect };
        const view = mount(fs, 'a.ts');
        await running(1);
        view.destroy();
        await stopped();
        expect(connect).not.toHaveBeenCalled();
    }, 60000);

    it('outlives its last file by the stop delay, kept by a file that comes back within it', async () => {
        setLanguageServerStopDelay(60000);
        const terminate = vi.spyOn(Worker.prototype, 'terminate');
        const fs = memoryVfs({ 'a.ts': 'const a = 1' });
        const first = mount(fs, 'a.ts');
        await running(1);
        // As a note's fence re-drawn: the view destroyed, a new one made.
        first.destroy();
        await running(0);
        mount(fs, 'a.ts');
        await running(1);
        expect(terminate).not.toHaveBeenCalled();
        // The delay shortened and the last view gone: stopped.
        setLanguageServerStopDelay(0);
        for (const view of views) view.destroy();
        await stopped();
        expect(terminate).toHaveBeenCalledTimes(1);
    }, 60000);
});

describe('A code block on its own, while its vault is prepared', () => {
    it('says how far the preparation has come in its toolbar, in one line, then opens the file', async () => {
        // A fake slow restore: three files written one at a time, each when
        // the test lets it, into a store the code block reaches through a
        // filesystem not open yet (storage's `deferredVfs`).
        const store = memoryVfs();
        let opened!: (fs: VfsInterface) => void;
        const fs = deferredVfs(new Promise<VfsInterface>((resolve) => (opened = resolve)));
        const view = mount(fs, 'c.ts', true);
        const steps: (() => void)[] = [];
        const next = () => new Promise<void>((resolve) => steps.push(resolve));
        const files = ['a.ts', 'b.ts', 'c.ts'];
        const restoring = (async () => {
            showToolbarProgress(view, { done: 0, total: files.length });
            for (const [i, path] of files.entries()) {
                await next();
                await store.writeFile(path, `export const n = ${i};\n`);
                showToolbarProgress(view, { done: i + 1, total: files.length });
            }
            showToolbarProgress(view, null);
            opened(store);
        })();
        const line = () => view.dom.querySelector<HTMLElement>('.cm-search-status.cm-search-progress');
        const until = async (cond: () => boolean) => {
            for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => requestAnimationFrame(r));
            expect(cond()).toBe(true);
        };
        await until(() => line()?.textContent === 'Preparing the vault… 0/3');
        const first = line()!;
        // Drawn: a box on screen, in the toolbar's list.
        expect(first.getBoundingClientRect().height).toBeGreaterThan(0);
        expect(first.closest('.cm-toolbar-panel')?.getAttribute('data-progress')).toBe('0/3');
        // A click elsewhere (into the empty code) leaves it up.
        view.contentDOM.click();
        document.body.click();
        expect(line()).toBe(first);
        for (let i = 1; i <= files.length; i++) {
            await until(() => steps.length === i);
            steps[i - 1]();
            if (i < files.length) {
                await until(() => line()?.textContent === `Preparing the vault… ${i}/3`);
                // The same line, its text changed: nothing drawn again.
                expect(line()).toBe(first);
            }
        }
        await restoring;
        await loaded(view, 'c.ts');
        expect(line()).toBeNull();
        expect(view.dom.querySelector('.cm-toolbar-panel')?.hasAttribute('data-progress')).toBe(false);
        expect(view.state.doc.toString()).toBe('export const n = 2;\n');
    });
});
