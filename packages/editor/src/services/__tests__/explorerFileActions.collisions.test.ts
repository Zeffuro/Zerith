import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    consoleMessage: vi.fn(),
    files: new Map<string, Uint8Array>(),
    list: vi.fn<(path: string) => Promise<Array<{ name: string }>>>(),
    refresh: vi.fn(),
}));

vi.mock('../../store/actions/consoleMessageActions', () => ({ executeConsoleMessageAction: mocks.consoleMessage }));
vi.mock('../../store/actions/projectTreeActions', () => ({
    executeProjectTreeRefreshAction: mocks.refresh,
    getCurrentProjectPath: () => '/project',
}));
vi.mock('../../store/storeBootstrap', () => ({ useProjectStore: { getState: () => ({ projectPath: '/project' }) } }));
vi.mock('../../store/useReferenceStore', () => ({ useReferenceStore: {} }));
vi.mock('../../store/useWorkbenchStore', () => ({ useWorkbenchStore: {} }));
vi.mock('../assetLibraryMetadata', () => ({}));
vi.mock('../assetReferenceRewrite', () => ({}));
vi.mock('../projectOpeners', () => ({}));
vi.mock('../referenceScanner', () => ({}));
vi.mock('../fs', () => {
    const exclusive = (path: string, bytes: Uint8Array) => {
        if (mocks.files.has(path)) return Promise.reject(Object.assign(new Error('Destination already exists.'), { code: 'alreadyExists' }));
        mocks.files.set(path, new Uint8Array(bytes));
        return Promise.resolve();
    };
    return {
        fsDirname: (path: string) => Promise.resolve(path.slice(0, path.lastIndexOf('/'))),
        fsJoin: (...parts: string[]) => Promise.resolve(parts.join('/')),
        fsMkdir: vi.fn(),
        fsOpenPath: vi.fn(),
        fsPickDirectory: vi.fn(),
        fsReadBinaryFile: (path: string) => Promise.resolve(new Uint8Array(mocks.files.get(path)!)),
        fsReadDirectory: mocks.list,
        fsReadTextFile: vi.fn(),
        fsRemove: vi.fn(),
        fsRename: vi.fn(),
        fsWriteBinaryFile: (path: string, bytes: Uint8Array) => { mocks.files.set(path, new Uint8Array(bytes)); return Promise.resolve(); },
        fsWriteBinaryFileExclusive: exclusive,
        fsWriteTextFile: (path: string, content: string, options?: { createOnly?: boolean }) => {
            const bytes = new TextEncoder().encode(content);
            if (options?.createOnly) return exclusive(path, bytes);
            mocks.files.set(path, bytes);
            return Promise.resolve();
        },
    };
});

import { createFileInDirectory, duplicatePath } from '../explorerFileActions';

function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>(complete => { resolve = complete; });
    return { promise, resolve };
}

function holdListings(count: number) {
    const listed = deferred();
    const release = deferred();
    for (let index = 0; index < count; index++) {
        mocks.list.mockImplementationOnce(async () => {
            const entries = [...mocks.files.keys()].map(path => ({ name: path.slice(path.lastIndexOf('/') + 1) }));
            count -= 1;
            if (count === 0) listed.resolve();
            await release.promise;
            return entries;
        });
    }
    return { listed: listed.promise, release: release.resolve };
}

describe('explorer create and duplicate collisions', () => {
    beforeEach(() => {
        mocks.files.clear();
        mocks.refresh.mockClear();
        mocks.consoleMessage.mockClear();
        mocks.list.mockReset().mockResolvedValue([]);
        vi.spyOn(console, 'error').mockImplementation(() => {});
    });
    afterEach(() => vi.restoreAllMocks());

    it.each(['create', 'duplicate'])('preserves an external file that appears after the %s listing', async operation => {
        mocks.files.set('/project/source.bin', new Uint8Array([1, 2, 3]));
        const gate = holdListings(1);
        const target = operation === 'create' ? '/project/new.txt' : '/project/source copy.bin';
        const pending = operation === 'create'
            ? createFileInDirectory('/project', 'new.txt', 'candidate')
            : duplicatePath('/project/source.bin');
        await gate.listed;
        const sentinel = new Uint8Array([255, 0, 128]);
        mocks.files.set(target, sentinel);
        gate.release();
        expect(await pending).toBeUndefined();
        expect(mocks.files.get(target)).toEqual(sentinel);
        expect(mocks.files.get('/project/source.bin')).toEqual(new Uint8Array([1, 2, 3]));
        expect(mocks.refresh).not.toHaveBeenCalled();
        expect(mocks.consoleMessage).toHaveBeenCalledWith('editor', 'error', expect.any(String), expect.stringContaining('already exists'));
    });

    it('allows exactly one concurrent create without replacing the winning bytes', async () => {
        const gate = holdListings(2);
        const first = createFileInDirectory('/project', 'new.txt', 'first');
        const second = createFileInDirectory('/project', 'new.txt', 'second');
        await gate.listed;
        gate.release();
        const results = await Promise.all([first, second]);
        expect(results.filter(Boolean)).toEqual(['/project/new.txt']);
        const winner = results[0] ? 'first' : 'second';
        expect(new TextDecoder().decode(mocks.files.get('/project/new.txt'))).toBe(winner);
        expect(mocks.refresh).toHaveBeenCalledOnce();
    });

    it('allows exactly one concurrent duplicate and preserves source and winning copy', async () => {
        const bytes = new Uint8Array([1, 2, 3]);
        mocks.files.set('/project/source.bin', bytes);
        const gate = holdListings(2);
        const first = duplicatePath('/project/source.bin');
        const second = duplicatePath('/project/source.bin');
        await gate.listed;
        gate.release();
        const results = await Promise.all([first, second]);
        expect(results.filter(Boolean)).toEqual(['/project/source copy.bin']);
        expect(mocks.files.get('/project/source.bin')).toEqual(bytes);
        expect(mocks.files.get('/project/source copy.bin')).toEqual(bytes);
        expect(mocks.refresh).toHaveBeenCalledOnce();
    });
});
