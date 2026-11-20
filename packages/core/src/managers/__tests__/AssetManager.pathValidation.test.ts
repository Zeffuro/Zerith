import { Assets } from 'pixi.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createAudioManagerMock } from '../../test-utils/audioHarness';
import { AssetManager } from '../AssetManager';
import { SpritesheetManager } from '../SpritesheetManager';

function fixture() {
    const loadAudiosheet = vi.fn(async () => {});
    const preloadAudio = vi.fn(async () => {});
    const audio = createAudioManagerMock({ loadAudiosheet, preloadAudio });
    const resolve = vi.fn((url: string) => `preview:${url}`);
    const assets = new AssetManager(audio, new SpritesheetManager(), resolve);
    const load = vi.spyOn(Assets, 'load').mockResolvedValue({});
    const validatePath = vi.fn((path: string) => {
        if (!path.startsWith('/assets/') || path.split('/').includes('..')) throw new Error(`Unsafe asset path: ${path}`);
    });
    const options = { strict: true, validatePath };
    return { assets, load, loadAudiosheet, options, preloadAudio, resolve, validatePath };
}

afterEach(() => vi.restoreAllMocks());

describe('per-request scene preload asset paths', () => {
    it('rejects the authored texture path before asking the locale mapper to rewrite it', async () => {
        const { assets, load, options, resolve } = fixture();
        const map = vi.fn(() => '/assets/transformed.png');
        assets.setImageResolver(map);
        await expect(assets.preloadSceneAssets([{ assetUrl: 'https://remote.invalid/image.png', type: 'background' }], options))
            .rejects.toThrow('Unsafe asset path');
        expect(map).not.toHaveBeenCalled();
        expect(resolve).not.toHaveBeenCalled();
        expect(load).not.toHaveBeenCalled();
    });

    it('checks a localized texture before resolution even when ordinary preload cached it', async () => {
        const { assets, load, options, resolve, validatePath } = fixture();
        const mapped = 'https://remote.invalid/localized.png';
        assets.setImageResolver(() => mapped);
        const script = [{ assetUrl: '/assets/source.png', type: 'background' }];
        await assets.preloadSceneAssets(script, { strict: true });
        await expect(assets.preloadSceneAssets(script, options)).rejects.toThrow(mapped);
        expect(validatePath.mock.calls).toEqual([['/assets/source.png'], [mapped]]);
        expect(resolve).toHaveBeenCalledExactlyOnceWith(mapped);
        expect(load).toHaveBeenCalledExactlyOnceWith(`preview:${mapped}`);
    });

    it('rejects direct audio and an unsafe cue sheet before resolving either source', async () => {
        const { assets, load, loadAudiosheet, options, preloadAudio, resolve, validatePath } = fixture();
        await expect(assets.preloadSceneAssets([
            { assetUrl: 'https://remote.invalid/music.ogg', type: 'bgm' },
            { assetUrl: '/assets/../outside.json:click', type: 'sfx' },
        ], options)).rejects.toThrow('Unsafe asset path');
        expect(validatePath.mock.calls).toEqual([['https://remote.invalid/music.ogg'], ['/assets/../outside.json']]);
        expect(resolve).not.toHaveBeenCalled();
        expect(load).not.toHaveBeenCalled();
        expect(preloadAudio).not.toHaveBeenCalled();
        expect(loadAudiosheet).not.toHaveBeenCalled();
    });

    it.each([
        { path: '/assets/sfx/../click.wav', source: '../click.wav' },
        { path: 'https://remote.invalid/click.wav', source: 'https://remote.invalid/click.wav' },
    ])('rejects cue source $source after reading only the local descriptor', async ({ path, source }) => {
        const { assets, load, loadAudiosheet, options, resolve, validatePath } = fixture();
        const sheet = '/assets/sfx/cues.json';
        load.mockResolvedValue({ cues: { click: { start: 0 } }, source });
        await expect(assets.preloadSceneAssets([{ assetUrl: `${sheet}:click`, type: 'sfx' }], options)).rejects.toThrow(path);
        expect(validatePath.mock.calls).toEqual([[sheet], [path]]);
        expect(resolve).toHaveBeenCalledExactlyOnceWith(sheet);
        expect(load).toHaveBeenCalledExactlyOnceWith(`preview:${sheet}`);
        expect(loadAudiosheet).not.toHaveBeenCalled();
    });

    it('accepts a mapped local texture and resolves a relative cue source', async () => {
        const { assets, load, loadAudiosheet, options, preloadAudio, resolve, validatePath } = fixture();
        const cue = { click: { start: 0 } }, sheet = '/assets/sfx/cues.json';
        const mapped = '/assets/translated.png', source = '/assets/sfx/click.wav';
        assets.setImageResolver(() => mapped);
        load.mockResolvedValueOnce({}).mockResolvedValueOnce({ cues: cue, source: 'click.wav' });
        await assets.preloadSceneAssets([
            { assetUrl: '/assets/source.png', type: 'background' },
            { assetUrl: `${sheet}:click`, type: 'sfx' },
        ], options);
        expect(validatePath.mock.calls).toEqual([['/assets/source.png'], [mapped], [sheet], [source]]);
        expect(resolve.mock.calls).toEqual([[mapped], [sheet], [source]]);
        expect(preloadAudio).toHaveBeenCalledExactlyOnceWith(`preview:${source}`);
        expect(loadAudiosheet).not.toHaveBeenCalled();
    });
});
