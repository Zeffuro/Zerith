import { Container, Sprite, Texture } from 'pixi.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { IDisplayManager, ISpritesheetManager, IStateManager } from '../../interfaces/managers';

import { EventBus } from '../../managers/EventBus';
import { createAssetManagerMock, createLoggerMock } from '../../test-utils/audioHarness';
import { createDefaultSystemState } from '../../types';
import { SpriteHandler } from '../SpriteHandler';

function fixture() {
    const layer = new Container(), load = vi.fn(() => Promise.resolve(Texture.EMPTY)), state = { system: createDefaultSystemState() };
    const assets = createAssetManagerMock({ load: <T>() => load() as Promise<T> });
    const characters = { guide: { animations: { wave: { frames: ['one.png', 'two.png'], speed: 10 } }, displayName: 'Guide', name: 'Guide' } };
    const handler = new SpriteHandler(assets, { getLayer: () => layer, height: 720, width: 1280 } as unknown as IDisplayManager,
        new EventBus(), createLoggerMock(), {} as ISpritesheetManager, state as IStateManager, () => ({ characters }));
    return { handler, layer, load, state };
}
afterEach(() => vi.restoreAllMocks());

describe('restore-only sprite opacity', () => {
    it('preserves physical/model alpha while restoring a completed animation frame', async () => {
        const h = fixture(), saved = createDefaultSystemState();
        saved.sprites.guide = { alpha: 0.4, animation: 'wave', animationFrame: 1, assetUrl: 'saved.png' };
        await h.handler.restoreSystem(saved);
        expect((h.layer.children[0] as Sprite).alpha).toBe(0.4);
        expect(h.state.system.sprites.guide).toMatchObject({ alpha: 0.4, animation: 'wave', animationFrame: 1 });
        h.handler.destroy();
    });

    it.each(['reset', 'owner', 'newer'] as const)('does not apply old opacity after %s retirement', async action => {
        const h = fixture(), saved = createDefaultSystemState(); let finish!: (texture: Texture) => void, owns = true;
        saved.sprites.guide = { alpha: 0.4, assetUrl: 'old.png' };
        h.load.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
        const pending = h.handler.restoreSystem(saved, () => owns);
        if (action === 'reset') h.handler.reset();
        if (action === 'owner') owns = false;
        if (action === 'newer') await h.handler.execute({ action: 'show', assetUrl: 'new.png', id: 'guide', type: 'sprite' });
        finish(Texture.EMPTY); await pending;
        if (action === 'newer') {
            expect((h.layer.children[0] as Sprite).alpha).toBe(1);
            expect(h.state.system.sprites.guide).toMatchObject({ assetUrl: 'new.png' });
            expect(h.state.system.sprites.guide.alpha).toBeUndefined();
        } else { expect(h.layer.children).toHaveLength(0); expect(h.state.system.sprites).toEqual({}); }
        h.handler.destroy();
    });
});
