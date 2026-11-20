import { AssetManager, SpritesheetManager } from '@zeffuro/zerith-core';
import { createRuntimeLocalization } from '@zeffuro/zerith-core/utils/Localization';
import { Assets } from 'pixi.js';
import { afterEach, expect, it, vi } from 'vitest';

import { createPlayerLocaleLoader } from '../playerLocaleLoad';

vi.mock('@pixi/sound', async () => {
    const { createPixiSoundMock } = await import('../../../../core/src/test-utils/pixiSoundMock');
    return { sound: createPixiSoundMock() };
});

function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }
function fixture() {
    const localization = createRuntimeLocalization({ defaultLocale: 'en', locales: Object.fromEntries(['en', 'fr'].map(locale => [locale, { locale, namespaces: {} }])), profiles: { en: { images: { 'a.png': 'en.png' } }, fr: { images: { 'a.png': 'fr.png' } } } });
    const assets = new AssetManager({} as never, new SpritesheetManager(), url => `https://export.test/sub/${url}`);
    assets.setImageResolver(url => localization.resources.image(url), () => localization.resources.key());
    const released = vi.fn();
    const loader = createPlayerLocaleLoader(localization, () => released);
    return { assets, loader, localization, released };
}
afterEach(() => vi.restoreAllMocks());

it('uses the staged image during real typed restore loading, retaining the committed locale on failure and committing before lease release', async () => {
    const h = fixture();
    const load = vi.spyOn(Assets, 'load').mockResolvedValue({});
    await expect(h.loader.load({ kind: 'locale', locale: 'fr' }, async () => {
        expect(h.localization.getSelection()).toEqual({ kind: 'locale', locale: 'en' });
        await h.assets.loadTexture('a.png');
        expect(load).toHaveBeenLastCalledWith('https://export.test/sub/fr.png');
        throw new Error('Save validation failed');
    })).rejects.toThrow('Save validation failed');
    await h.assets.loadTexture('a.png');
    expect(load).toHaveBeenLastCalledWith('https://export.test/sub/en.png');
    await h.loader.load({ kind: 'locale', locale: 'fr' }, async () => { await h.assets.loadTexture('a.png'); });
    expect(h.localization.getSelection()).toEqual({ kind: 'locale', locale: 'fr' });
    expect(h.released).toHaveBeenCalledTimes(2);
    h.loader.dispose(); h.assets.destroy();
});

it('does not let an older release clear a newer still-pending stage and refuses that older texture result', async () => {
    const h = fixture();
    const next = deferred<void>(), oldTexture = deferred<Record<string, unknown>>();
    vi.spyOn(Assets, 'load').mockReturnValueOnce(oldTexture.promise);
    const old = h.loader.load({ kind: 'locale', locale: 'fr' }, async () => { await h.assets.loadTexture('a.png'); });
    const oldRefusal = expect(old).rejects.toThrow('locale or owner changed');
    const latest = h.loader.load({ kind: 'source' }, () => next.promise);
    oldTexture.resolve({}); await oldRefusal;
    expect(h.localization.resources.image('a.png')).toBe('a.png');
    next.resolve(); expect(await latest).toBe(true);
    expect(h.localization.getSelection()).toEqual({ kind: 'source' });
    expect(h.localization.resources.image('a.png')).toBe('a.png');
    h.loader.dispose(); h.assets.destroy();
});
