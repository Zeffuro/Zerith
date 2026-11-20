import { describe, expect, it, vi } from 'vitest';

import type { SceneMap, Script } from '../../types';

import { SceneManager } from '../SceneManager';

function context() {
    const preloadSceneAssets = vi.fn(() => Promise.resolve());
    const error = vi.fn();
    const manager = new SceneManager({ assets: { preloadSceneAssets }, events: { emit: vi.fn() }, logger: { error } });
    return { error, manager, preloadSceneAssets };
}

describe('own scene names', () => {
    it('adds a scene without invoking an inherited setter', async () => {
        const { manager } = context();
        const set = vi.fn(() => { throw new Error('inherited scene setter'); });
        manager.loadScenes(Object.create(Object.defineProperty({}, 'intro', { set })) as SceneMap);
        manager.addScene('intro', []);
        expect(manager.hasScene('intro')).toBe(true);
        await manager.jumpToScene('intro');
        expect(manager.currentSceneName).toBe('intro');
        expect(set).not.toHaveBeenCalled();
    });

    it.each(['__proto__', 'constructor', 'toString'])('plays valid own %s scenes loaded or added', async (key) => {
        const { manager, preloadSceneAssets } = context();
        const script: Script = [{ name: key, type: 'label' }];
        manager.loadScenes(JSON.parse(`{"${key}":[]}`) as SceneMap);
        expect(manager.hasScene(key)).toBe(true);
        await manager.jumpToScene(key);
        manager.loadScenes({});
        manager.addScene(key, script);
        expect(manager.hasScene(key)).toBe(true);
        await manager.jumpToScene(key);
        expect(manager.currentSceneName).toBe(key);
        expect(manager.script).toEqual(script);
        expect(preloadSceneAssets).toHaveBeenCalledTimes(2);
    });

    it.each(['__proto__', 'constructor', 'toString', 'hidden'])('refuses inherited %s without reading a getter or preloading', async (key) => {
        const { error, manager, preloadSceneAssets } = context();
        const getter = vi.fn(() => { throw new Error('inherited scene'); });
        manager.loadScenes(Object.create(Object.defineProperty({}, key, { get: getter })) as SceneMap);
        expect(manager.hasScene(key)).toBe(false);
        await expect(manager.jumpToScene(key)).resolves.toBeUndefined();
        await expect(manager.prepareSaveRestore(key, 0)).rejects.toThrow(/missing/);
        expect(getter).not.toHaveBeenCalled();
        expect(preloadSceneAssets).not.toHaveBeenCalled();
        expect(error).toHaveBeenCalledWith(`Scene '${key}' missing.`);
        expect(manager.currentSceneName).toBe('');
    });
});
