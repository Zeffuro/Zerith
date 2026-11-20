import type { Texture } from 'pixi.js';

import { describe, expect, it, vi } from 'vitest';

import type { ISpritesheetManager } from '../../../interfaces/managers';
import type { CharacterDefinition } from '../../../types/Character';
import type { Logger } from '../../../utils/Logger';

import { createAssetManagerMock } from '../../../test-utils/audioHarness';
import { SpriteTextureResolver } from '../SpriteTextureResolver';

function context(characters: Record<string, CharacterDefinition>) {
    const texture = {} as Texture;
    const load = vi.fn(() => Promise.resolve(texture));
    const assets = createAssetManagerMock({ load: load as ReturnType<typeof createAssetManagerMock>['load'] });
    const spritesheets = { getFrame: vi.fn(() => texture), has: vi.fn(() => true), load: vi.fn() } as unknown as ISpritesheetManager;
    const warn = vi.fn();
    const resolver = new SpriteTextureResolver(assets, spritesheets, { warn } as unknown as Logger, () => ({ characters }));
    return { load, resolver, texture, warn };
}

describe('own sprite dictionaries', () => {
    it.each(['__proto__', 'constructor', 'toString', 'hidden'])('ignores inherited character %s getters', async (key) => {
        const getter = vi.fn(() => { throw new Error('inherited character'); });
        const { load, resolver } = context(Object.create(Object.defineProperty({}, key, { get: getter })) as Record<string, CharacterDefinition>);
        expect(resolver.findCharacter(key)).toBeUndefined();
        await expect(resolver.resolveTexture({ action: 'show', id: key, pose: 'normal', type: 'sprite' })).resolves.toBeUndefined();
        expect(getter).not.toHaveBeenCalled();
        expect(load).not.toHaveBeenCalled();
    });

    it.each(['__proto__', 'constructor', 'toString'])('resolves own %s character, pose and animation names', async (key) => {
        const character = JSON.parse(`{"animations":{"${key}":{"frames":["wave.png"]}},"displayName":"Juno","name":"Juno","poses":{"${key}":"normal.png"}}`) as CharacterDefinition;
        const { load, resolver, texture } = context({ [key]: character });
        expect(resolver.findCharacter(key)).toBe(character);
        expect(resolver.findCharacter(key.toUpperCase())).toBe(character);
        await expect(resolver.resolveTexture({ action: 'show', id: key, pose: key, type: 'sprite' })).resolves.toBe(texture);
        await expect(resolver.resolveAnimation(key, key)).resolves.toEqual({ loop: false, speed: 100, textures: [texture] });
        expect(load).toHaveBeenCalledWith('normal.png');
        expect(load).toHaveBeenCalledWith('wave.png');
    });

    it.each(['__proto__', 'constructor', 'toString', 'hidden'])('ignores inherited pose and animation %s getters', async (key) => {
        const getter = vi.fn(() => { throw new Error('inherited sprite entry'); });
        const prototype = Object.defineProperty({}, key, { get: getter });
        const animations = Object.create(prototype) as NonNullable<CharacterDefinition['animations']>;
        const poses = Object.create(prototype) as NonNullable<CharacterDefinition['poses']>;
        const { load, resolver, warn } = context({ juno: { animations, displayName: 'Juno', name: 'Juno', poses } });
        await expect(resolver.resolveTexture({ action: 'show', id: 'juno', pose: key, type: 'sprite' })).resolves.toBeUndefined();
        await expect(resolver.resolveAnimation('juno', key)).resolves.toBeUndefined();
        expect(getter).not.toHaveBeenCalled();
        expect(load).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledTimes(2);
    });
});
