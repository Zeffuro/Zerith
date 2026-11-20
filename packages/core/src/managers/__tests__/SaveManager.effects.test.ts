import { describe, expect, it, vi } from 'vitest';

import { createDefaultSystemState } from '../../types';
import { SaveManager } from '../SaveManager';

describe('saved settled presentation', () => {
    it('round-trips fade opacity and completed animation frames through real save storage', async () => {
        const slots = new Map<string, string>();
        const system = { ...createDefaultSystemState(), fadeAlpha: 0.4, sprites: { guide: { animation: 'wave', animationFrame: 1, assetUrl: 'guide.png' } } };
        const manager = new SaveManager({ getCurrentSceneName: () => 'intro', getLastSavePoint: () => 0,
            getStateSnapshot: () => ({}), getSystemSnapshot: () => system, logInfo: vi.fn(), logWarn: vi.fn(), serializeItems: () => [] },
        { getItem: key => slots.get(key), removeItem: key => { slots.delete(key); }, setItem: (key, value) => { slots.set(key, value); } });
        manager.save(1);
        system.fadeAlpha = 0; system.sprites.guide.animationFrame = 0;
        const loaded = await manager.load(1);
        expect(loaded?.system.fadeAlpha).toBe(0.4);
        expect(loaded?.system.sprites.guide).toMatchObject({ animation: 'wave', animationFrame: 1 });
    });
});
