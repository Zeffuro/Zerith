import { Assets, Texture } from 'pixi.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { BackgroundHandler } from '../../handlers/BackgroundHandler';
import { AssetManager } from '../../managers/AssetManager';
import { SpritesheetManager } from '../../managers/SpritesheetManager';
import { createAudioManagerMock, createDisplayManagerMock, createEventBusMock, createStateManagerMock } from '../../test-utils/audioHarness';
import { collectCompiledContentCacheSources, collectLocaleResourceDependencies, compileContentManifest } from '../../utils/ContentCompiler';
import { createRuntimeLocalization } from '../presentationLocalization';

const profiles = { fr: { font: { assetUrl: 'fonts/fr.woff2', family: 'French' }, images: { 'a.png': 'fr.png', 'fr.png': 'twice.png' }, voices: { 'scene.A': { a: 'fr.ogg', b: { assetUrl: 'fr-sheet.json', cue: 'one' } } } } };
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('typed texture presentation gateway and export collection', () => {
    it('maps texture loads and strict preloads once before URL resolution, leaving audio/generic loads and source state untouched', async () => {
        const localization = createRuntimeLocalization({ defaultLocale: 'fr', locales: { fr: { locale: 'fr', namespaces: {} } }, profiles });
        const resolve = vi.fn((url: string) => `https://export.test/sub/${url}`);
        const load = vi.spyOn(Assets, 'load').mockResolvedValue(Texture.EMPTY as unknown as Record<string, unknown>);
        const assets = new AssetManager(createAudioManagerMock(), new SpritesheetManager(), resolve);
        assets.setImageResolver(url => localization.resources.image(url), () => localization.resources.key());
        await assets.loadTexture('a.png');
        expect(load).toHaveBeenLastCalledWith('https://export.test/sub/fr.png');
        await assets.load('a.png');
        expect(load).toHaveBeenLastCalledWith('https://export.test/sub/a.png');
        expect(await assets.resolve('a.png')).toBe('https://export.test/sub/a.png');
        await assets.preloadSceneAssets([{ assetUrl: 'a.png', type: 'background' }], { strict: true });
        expect(load).toHaveBeenLastCalledWith('https://export.test/sub/fr.png');
        const state = createStateManagerMock();
        const handler = new BackgroundHandler(assets, createDisplayManagerMock(), state, createEventBusMock());
        await handler.execute({ assetUrl: 'a.png', type: 'background' });
        expect(state.system.background).toBe('a.png');
        localization.setSelection({ kind: 'source' });
        await handler.execute({ assetUrl: 'a.png', type: 'background' });
        expect(load).toHaveBeenLastCalledWith('https://export.test/sub/a.png');
        handler.destroy(); assets.destroy();
    });

    it('collects every profile font/image/voice and cue descriptor into compiled cache sources, with no authored script changes', () => {
        const manifest = { localization: { profiles }, scenes: { A: 'scene.json' } };
        const scenes = { A: [{ assetUrl: 'a.png', type: 'background' }] };
        const before = JSON.stringify(scenes);
        expect(collectLocaleResourceDependencies(manifest)).toEqual({ audio: ['fr.ogg'], audiosheets: ['fr-sheet.json'], fonts: ['fonts/fr.woff2'], spritesheets: [], textures: ['fr.png', 'twice.png'] });
        const compiled = compileContentManifest({ manifest, scenes });
        const sources = collectCompiledContentCacheSources(manifest, compiled);
        for (const path of ['fr.ogg', 'fr-sheet.json', 'fonts/fr.woff2', 'fr.png', 'twice.png']) expect(sources).toContainEqual({ kind: 'asset', path });
        expect(JSON.stringify(scenes)).toBe(before);
        expect(() => collectLocaleResourceDependencies({ localization: { profiles: { fr: { images: { 'a.png': '' } } } } })).toThrow('Invalid locale resource');
    });
    it('rejects a pending texture after staged-load failure or owner disposal before a handler can publish it', async () => {
        const localization = createRuntimeLocalization({ defaultLocale: 'en', locales: Object.fromEntries(['en', 'fr'].map(locale => [locale, { locale, namespaces: {} }])), profiles: { en: { images: { 'a.png': 'en.png' } }, fr: { images: { 'a.png': 'fr.png' } } } });
        const assets = new AssetManager(createAudioManagerMock(), new SpritesheetManager());
        assets.setImageResolver(url => localization.resources.image(url), () => localization.resources.key());
        let finish!: (texture: Record<string, unknown>) => void;
        vi.spyOn(Assets, 'load').mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
        const state = createStateManagerMock();
        state.system.background = 'previous.png';
        const handler = new BackgroundHandler(assets, createDisplayManagerMock(), state, createEventBusMock());
        const release = localization.stageResources!({ kind: 'locale', locale: 'fr' });
        const pending = handler.execute({ assetUrl: 'a.png', type: 'background' });
        const refusal = expect(pending).rejects.toThrow('locale or owner changed');
        for (let index = 0; index < 4; index++) await Promise.resolve();
        release(); finish(Texture.EMPTY as unknown as Record<string, unknown>);
        await refusal;
        expect(state.system.background).toBe('previous.png');
        let resolveOwned!: (texture: Record<string, unknown>) => void;
        vi.spyOn(Assets, 'load').mockImplementationOnce(() => new Promise(resolve => { resolveOwned = resolve; }));
        const retired = assets.loadTexture('a.png');
        const retiredRefusal = expect(retired).rejects.toThrow('owner changed');
        for (let index = 0; index < 4; index++) await Promise.resolve();
        assets.destroy(); resolveOwned({}); await retiredRefusal;
        handler.destroy();
    });

});
