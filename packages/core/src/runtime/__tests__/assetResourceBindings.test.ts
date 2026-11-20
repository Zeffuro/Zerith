import { Assets, Texture } from 'pixi.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AssetManager } from '../../managers/AssetManager';
import { SpritesheetManager } from '../../managers/SpritesheetManager';
import { createAudioManagerMock } from '../../test-utils/audioHarness';
import { captureAssetResourceBindings } from '../assetResourceBindings';

const identity = (url: string) => url;
const sameProfile = () => 'same';
const alternate = (url: string) => `other/${url}`;

function fixture() {
    const sheets = new SpritesheetManager(), assets = new AssetManager(createAudioManagerMock(), sheets);
    return { assets, sheets };
}
afterEach(() => vi.restoreAllMocks());

describe('native presentation resource bindings', () => {
    it('proves native pointers without calling resolver/scope/snapshot functions or sampling live preferences', () => {
        const h = fixture(); let locale = 'en';
        const image = vi.fn((url: string) => url), resolver = vi.fn((url: string) => url), scope = vi.fn(() => locale), snapshot = vi.fn(() => image);
        h.assets.setResolver(resolver); h.assets.setImageResolver(image, scope);
        h.sheets.setResolver(resolver); h.sheets.setImageResolver(image, scope, snapshot);
        const current = captureAssetResourceBindings(h.assets, h.sheets);
        expect(current()).toBe(true); locale = 'fr'; expect(current()).toBe(true);
        for (const callback of [resolver, image, scope, snapshot]) expect(callback).not.toHaveBeenCalled();
        h.assets.destroy(); h.sheets.destroy(); expect(current()).toBe(false);
    });

    it.each(['asset-url', 'asset-image', 'sheet-url', 'sheet-image'] as const)('rejects %s setter ABA even when the same functions and key return', change => {
        const h = fixture(), resolver = identity, scope = sameProfile;
        h.assets.setResolver(resolver); h.assets.setImageResolver(resolver, scope);
        h.sheets.setResolver(resolver); h.sheets.setImageResolver(resolver, scope);
        const current = captureAssetResourceBindings(h.assets, h.sheets);
        const other = alternate;
        if (change === 'asset-url') { h.assets.setResolver(other); h.assets.setResolver(resolver); }
        if (change === 'asset-image') { h.assets.setImageResolver(other, scope); h.assets.setImageResolver(resolver, scope); }
        if (change === 'sheet-url') { h.sheets.setResolver(other); h.sheets.setResolver(resolver); }
        if (change === 'sheet-image') { h.sheets.setImageResolver(other, scope); h.sheets.setImageResolver(resolver, scope); }
        expect(current()).toBe(false); h.assets.destroy(); h.sheets.destroy();
    });

    it('refuses accessor/readonly pointer changes and native method replacements without invoking getters', () => {
        const getter = vi.fn(() => identity), h = fixture();
        const current = captureAssetResourceBindings(h.assets, h.sheets);
        Object.defineProperty(h.assets, 'imageResolver', { get: getter });
        expect(current()).toBe(false); expect(captureAssetResourceBindings(h.assets, h.sheets)()).toBe(false);
        expect(getter).not.toHaveBeenCalled();
        h.assets.destroy(); h.sheets.destroy();
        const next = fixture(); const native = captureAssetResourceBindings(next.assets, next.sheets);
        vi.spyOn(AssetManager.prototype, 'loadTexture').mockResolvedValue(Texture.EMPTY);
        expect(native()).toBe(false); next.assets.destroy(); next.sheets.destroy();
    });

    it.each(['load', 'preload'] as const)('refuses an old texture %s after a same-key resolver ABA', async action => {
        const h = fixture(), resolver = identity, scope = sameProfile;
        h.assets.setImageResolver(resolver, scope); let finish!: (value: Record<string, unknown>) => void;
        vi.spyOn(Assets, 'load').mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
        const pending = action === 'load' ? h.assets.loadTexture('image.png') : h.assets.preloadSceneAssets([{ assetUrl: 'image.png', type: 'background' }], { strict: true }); const refusal = expect(pending).rejects.toThrow('locale or owner changed');
        for (let index = 0; index < 8; index++) await Promise.resolve();
        h.assets.setImageResolver(url => `other/${url}`, scope); h.assets.setImageResolver(resolver, scope);
        finish(Texture.EMPTY as unknown as Record<string, unknown>); await refusal; h.assets.destroy(); h.sheets.destroy();
    });
});
