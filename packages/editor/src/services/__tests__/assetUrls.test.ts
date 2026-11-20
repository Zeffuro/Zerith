import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ read: vi.fn<(path: string) => Promise<Uint8Array>>() }));
vi.mock('../fs', () => ({ fsReadBinaryFile: mocks.read }));
vi.mock('../runtime/runtimeEnvironment', () => ({ isTauriRuntime: () => false }));

let assets: typeof import('../runtime/assetUrls');
const createUrl = vi.fn(() => 'blob:shared');
const revokeUrl = vi.fn();

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
    return { promise, reject, resolve };
}

function stubFileReader(result = 'data:image/png;base64,AQI=') {
    vi.stubGlobal('FileReader', class {
        result = result;
        private load?: () => void;
        addEventListener(event: string, callback: () => void) {
            if (event === 'load') this.load = callback;
        }
        readAsDataURL() { queueMicrotask(() => this.load?.()); }
    });
}

describe('browser asset URL ownership', () => {
    beforeEach(async () => {
        vi.resetModules();
        vi.resetAllMocks();
        mocks.read.mockResolvedValue(new Uint8Array([1, 2]));
        createUrl.mockReturnValue('blob:shared');
        vi.spyOn(URL, 'createObjectURL').mockImplementation(createUrl);
        vi.spyOn(URL, 'revokeObjectURL').mockImplementation(revokeUrl);
        assets = await import('../runtime/assetUrls');
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('shares pending reads within one resolver and owns every result until disposal', async () => {
        const read = deferred<Uint8Array>();
        mocks.read.mockReturnValue(read.promise);
        const resolver = assets.createProjectAssetResolver('/game');
        const first = resolver.resolve('/voice.ogg');
        const second = resolver.resolve('/voice.ogg');
        expect(mocks.read).toHaveBeenCalledTimes(1);
        read.resolve(new Uint8Array([1]));
        const urls = await Promise.all([first, second]);
        expect(urls).toEqual(['blob:shared', 'blob:shared']);
        expect(createUrl).toHaveBeenCalledTimes(1);
        const cached = await assets.resolveEditorAssetUrl('/game/voice.ogg');
        assets.releaseEditorAssetUrl(cached);
        expect(revokeUrl).not.toHaveBeenCalled();
        resolver.dispose();
        expect(revokeUrl).toHaveBeenCalledExactlyOnceWith('blob:shared');
        resolver.dispose();
        expect(revokeUrl).toHaveBeenCalledTimes(1);
        await assets.resolveEditorAssetUrl('/game/voice.ogg');
        expect(mocks.read).toHaveBeenCalledTimes(2);
        assets.releaseEditorAssetUrl('blob:shared');
    });

    it('releases a disposed resolver without invalidating another pending owner', async () => {
        const read = deferred<Uint8Array>();
        mocks.read.mockReturnValue(read.promise);
        const oldProject = assets.createProjectAssetResolver('/game');
        const currentProject = assets.createProjectAssetResolver('/game');
        const pending = [Promise.resolve(oldProject.resolve('/voice.ogg')), Promise.resolve(currentProject.resolve('/voice.ogg'))];
        oldProject.dispose();
        read.resolve(new Uint8Array([1]));
        await Promise.all(pending);
        expect(revokeUrl).not.toHaveBeenCalled();
        currentProject.dispose();
        currentProject.dispose();
        expect(revokeUrl).toHaveBeenCalledExactlyOnceWith('blob:shared');
    });

    it('reserves pending owners before a cache-hit caller can release the published URL', async () => {
        const read = deferred<Uint8Array>();
        mocks.read.mockReturnValue(read.promise);
        const resolver = assets.createProjectAssetResolver('/game');
        const first = resolver.resolve('/voice.ogg');
        const second = resolver.resolve('/voice.ogg');
        read.resolve(new Uint8Array([1]));
        queueMicrotask(() => {
            void assets.resolveEditorAssetUrl('/game/voice.ogg').then(url => assets.releaseEditorAssetUrl(url));
        });
        await Promise.all([first, second]);
        expect(revokeUrl).not.toHaveBeenCalled();
        resolver.dispose();
        expect(revokeUrl).toHaveBeenCalledExactlyOnceWith('blob:shared');
    });

    it('retries after a shared read failure', async () => {
        const read = deferred<Uint8Array>();
        mocks.read.mockReturnValueOnce(read.promise);
        const resolver = assets.createProjectAssetResolver('/game');
        const pending = Promise.allSettled([
            resolver.resolve('/missing.wav'),
            resolver.resolve('/missing.wav'),
        ]);
        read.reject(new Error('Missing file'));
        const results = await pending;
        expect(results.map(result => result.status)).toEqual(['rejected', 'rejected']);
        expect(createUrl).not.toHaveBeenCalled();
        await resolver.resolve('/missing.wav');
        expect(mocks.read).toHaveBeenCalledTimes(2);
        resolver.dispose();
    });

    it('lets a successor resolve before a retired same-project read settles', async () => {
        const staleRead = deferred<Uint8Array>();
        mocks.read.mockReturnValueOnce(staleRead.promise);
        const oldProject = assets.createProjectAssetResolver('/game');
        const oldResult = oldProject.resolve('/voice.ogg');
        oldProject.dispose();
        const currentProject = assets.createProjectAssetResolver('/game');
        const currentUrl = await currentProject.resolve('/voice.ogg');
        expect(currentUrl).toBe('blob:shared');
        expect(mocks.read).toHaveBeenCalledTimes(2);
        staleRead.resolve(new Uint8Array([9]));
        expect(await oldResult).toBe(currentUrl);
        expect(createUrl).toHaveBeenCalledTimes(1);
        expect(revokeUrl).not.toHaveBeenCalled();
        currentProject.dispose();
        expect(revokeUrl).toHaveBeenCalledExactlyOnceWith('blob:shared');
    });

    it('keeps standalone font reads independent across preview lifetimes', async () => {
        stubFileReader('data:font/woff;base64,AQI=');
        const staleRead = deferred<Uint8Array>();
        mocks.read.mockReturnValueOnce(staleRead.promise);
        const oldResult = assets.resolveProjectAssetUrl('/font.woff', '/game');
        const currentUrl = await assets.resolveProjectAssetUrl('/font.woff', '/game');
        expect(mocks.read).toHaveBeenCalledTimes(2);
        staleRead.resolve(new Uint8Array([9]));
        expect(await oldResult).toBe(currentUrl);
        expect(createUrl).not.toHaveBeenCalled();
        assets.releaseEditorAssetUrl(currentUrl);
        expect(revokeUrl).not.toHaveBeenCalled();
        assets.releaseEditorAssetUrl(currentUrl);
        expect(revokeUrl).not.toHaveBeenCalled();
        await assets.resolveProjectAssetUrl('/font.woff', '/game');
        expect(mocks.read).toHaveBeenCalledTimes(3);
        assets.releaseEditorAssetUrl(currentUrl);
    });

    it('counts identical image data URLs across paths without leaving stale cache entries', async () => {
        stubFileReader();
        const first = await assets.resolveEditorAssetUrl('/game/first.png');
        const second = await assets.resolveEditorAssetUrl('/game/copy.png');
        assets.releaseEditorAssetUrl(first);
        assets.releaseEditorAssetUrl(second);
        expect(revokeUrl).not.toHaveBeenCalled();
        const next = await assets.resolveEditorAssetUrl('/game/first.png');
        expect(mocks.read).toHaveBeenCalledTimes(3);
        assets.releaseEditorAssetUrl(next);
    });

    it('cannot publish a stale data URL after a successor finishes conversion', async () => {
        const conversions: Array<(url: string) => void> = [];
        vi.stubGlobal('FileReader', class {
            result = '';
            private load?: () => void;
            addEventListener(event: string, callback: () => void) {
                if (event === 'load') this.load = callback;
            }
            readAsDataURL() {
                conversions.push(url => { this.result = url; this.load?.(); });
            }
        });
        const oldResult = assets.resolveEditorAssetUrl('/game/cover.png');
        const currentResult = assets.resolveEditorAssetUrl('/game/cover.png');
        await Promise.resolve();
        expect(conversions).toHaveLength(2);
        conversions[1]('data:image/png;base64,CURRENT');
        const currentUrl = await currentResult;
        conversions[0]('data:image/png;base64,STALE');
        expect(await oldResult).toBe(currentUrl);
        assets.releaseEditorAssetUrl(currentUrl);
        assets.releaseEditorAssetUrl('data:image/png;base64,STALE');
        expect(await assets.resolveEditorAssetUrl('/game/cover.png')).toBe(currentUrl);
        expect(mocks.read).toHaveBeenCalledTimes(2);
        assets.releaseEditorAssetUrl(currentUrl);
        assets.releaseEditorAssetUrl(currentUrl);
    });

    it('passes external URLs through without reading or revoking them', async () => {
        const url = 'https://example.com/voice.ogg';
        expect(await assets.resolveEditorAssetUrl(url)).toBe(url);
        assets.releaseEditorAssetUrl(url);
        expect(mocks.read).not.toHaveBeenCalled();
        expect(revokeUrl).not.toHaveBeenCalled();
    });

    it('reads from disk for an isolated check even when the preview still owns the old URL', async () => {
        const preview = assets.createProjectAssetResolver('/game');
        expect(await preview.resolve('/audio.ogg')).toBe('blob:shared');
        mocks.read.mockRejectedValueOnce(new Error('File was removed'));
        const check = assets.createIsolatedProjectAssetResolver('/game');
        await expect(check.resolve('/audio.ogg')).rejects.toThrow('File was removed');
        expect(mocks.read).toHaveBeenCalledTimes(2);
        check.dispose();
        expect(revokeUrl).not.toHaveBeenCalled();
        preview.dispose();
        expect(revokeUrl).toHaveBeenCalledExactlyOnceWith('blob:shared');
    });

    it('does not publish an isolated URL after cancellation during a disk read', async () => {
        const read = deferred<Uint8Array>();
        mocks.read.mockReturnValueOnce(read.promise);
        const check = assets.createIsolatedProjectAssetResolver('/game');
        const pending = Promise.resolve(check.resolve('/audio.ogg'));
        check.dispose();
        read.resolve(new Uint8Array([1]));
        await expect(pending).rejects.toThrow('isolated asset check closed');
        expect(createUrl).not.toHaveBeenCalled();
    });
});
