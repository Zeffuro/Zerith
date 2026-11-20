import { Container, Sprite, Texture } from 'pixi.js';
import { describe, expect, it, vi } from 'vitest';

import type { IDisplayManager, ISpritesheetManager } from '../../interfaces/managers';

import { EventBus } from '../../managers/EventBus';
import { SaveManager } from '../../managers/SaveManager';
import { StateManager } from '../../managers/StateManager';
import { createAssetManagerMock, createLoggerMock } from '../../test-utils/audioHarness';
import { SpriteHandler } from '../SpriteHandler';

describe('reserved sprite IDs through rendering and saves', () => {
    it.each(['__proto__', 'constructor', 'toString'])('shows, moves, poses, restores and hides own %s', async (id) => {
        const layer = new Container();
        const events = new EventBus();
        const state = new StateManager(events);
        const assets = createAssetManagerMock({ load: <T>() => Promise.resolve(Texture.EMPTY as T) });
        const characters = { [id]: { displayName: id, name: id, poses: { normal: 'normal.png', smile: 'smile.png' } } };
        const handler = new SpriteHandler(assets, { getLayer: () => layer, height: 720, width: 1280 } as unknown as IDisplayManager,
            events, createLoggerMock(), {} as ISpritesheetManager, state, () => ({ characters }));
        try {
            await handler.execute({ action: 'show', id, pose: 'normal', type: 'sprite', x: 100, y: 200 });
            await handler.execute({ action: 'move', id, transition: 'instant', type: 'sprite', x: 300, y: 400 });
            await handler.execute({ action: 'pose', id, pose: 'smile', type: 'sprite' });
            expect(Object.hasOwn(state.system.sprites, id)).toBe(true);
            expect(state.system.sprites[id]).toMatchObject({ pose: 'smile', x: 300, y: 400 });
            const stored = new Map<string, string>();
            const saves = new SaveManager({
                getCurrentSceneName: () => 'intro', getLastSavePoint: () => 0,
                getStateSnapshot: () => state.state, getSystemSnapshot: () => state.system,
                logInfo: vi.fn(), logWarn: vi.fn(), serializeItems: () => [],
            }, {
                getItem: key => stored.get(key), removeItem: key => { stored.delete(key); },
                setItem: (key, value) => { stored.set(key, value); },
            });
            saves.save(1);
            const loaded = await saves.load(1);
            expect(loaded).toBeDefined();
            handler.reset();
            state.clear();
            state.replaceState(loaded!.state, loaded!.system);
            events.emit('state:loaded', loaded!);
            await vi.waitFor(() => expect(layer.children).toHaveLength(1));
            const restored = layer.children[0] as Sprite;
            expect(restored.label).toBe(`zerith-sprite:${id}`);
            expect({ x: restored.x, y: restored.y }).toEqual({ x: 300, y: 400 });
            expect(Object.hasOwn(state.system.sprites, id)).toBe(true);
            expect(state.system.sprites[id].pose).toBe('smile');
            await handler.execute({ action: 'hide', id, type: 'sprite' });
            expect(layer.children).toHaveLength(0);
            expect(Object.hasOwn(state.system.sprites, id)).toBe(false);
            expect(Object.getPrototypeOf(state.system.sprites)).toBe(Object.prototype);
        } finally {
            handler.destroy();
            events.destroy();
        }
    });
});
