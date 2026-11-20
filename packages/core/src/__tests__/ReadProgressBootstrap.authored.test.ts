import { describe, expect, it, vi } from 'vitest';

vi.mock('@pixi/sound', async () => {
    const { createPixiSoundMock } = await import('../test-utils/pixiSoundMock');
    return { sound: createPixiSoundMock() };
});
vi.mock('../managers/DisplayManager', async () => {
    const { createDisplayManagerMock } = await import('../test-utils/audioHarness');
    return { DisplayManager: class { constructor() { return createDisplayManagerMock(); } } };
});
vi.mock('../managers/InputManager', () => ({ InputManager: class { attach() {} destroy() {} detach() {} } }));

import { bootstrapEngine } from '../EngineBootstrap';
import { READ_PROGRESS_STORAGE_KEY } from '../managers/ReadProgressManager';

describe('bootstrap authored-key-only host scope', () => {
    it('isolates two same-title hosts without relocating legacy progress, slots or preferences', async () => {
        const legacyKey = `${READ_PROGRESS_STORAGE_KEY}:Same%20title`;
        const legacy = JSON.stringify({ lines: [['A', 'old']], version: 1 });
        const data = new Map([['player_preferences', 'old prefs'], ['zerith_save_1', 'old slot'], ['zerith_save_global', '{"preserved":true}'], [legacyKey, legacy]]);
        const storage = { getItem: (key: string) => data.get(key), removeItem: vi.fn(), setItem: vi.fn((key: string, value: string) => { data.set(key, value); }) };
        const reference = { lineId: 'same', unit: { kind: 'scene' as const, name: 'A' } };
        const common = { canvas: {} as HTMLCanvasElement, config: { storage }, manifest: { title: 'Same title' } };
        const first = await bootstrapEngine({ ...common, authoredReadStorageKey: 'project:A:authored' });
        const second = await bootstrapEngine({ ...common, authoredReadStorageKey: 'project:B:authored' });
        try {
            first.readProgress.markReadAuthored!(reference);
            expect(first.readProgress.hasReadAuthored!(reference)).toBe(true); expect(second.readProgress.hasReadAuthored!(reference)).toBe(false);
            expect(second.readProgress.hasRead('old', 'A')).toBe(true); expect(data.get(legacyKey)).toBe(legacy);
            expect(data.get('zerith_save_1')).toBe('old slot'); expect(data.get('player_preferences')).toBe('old prefs');
            expect(data.get('zerith_save_global')).toBe('{"preserved":true}');
            expect(storage.setItem.mock.calls.map(([key]) => key)).toEqual(['project:A:authored']); expect(storage.removeItem).not.toHaveBeenCalled();
        } finally { first.destroy(); second.destroy(); }
    });

    it('refuses an invalid authored host key before managers and storage are touched', async () => {
        const storage = { getItem: vi.fn(), removeItem: vi.fn(), setItem: vi.fn() };
        await expect(bootstrapEngine({ authoredReadStorageKey: '', canvas: {} as HTMLCanvasElement, config: { storage } })).rejects.toThrow('Invalid authored read storage key.');
        expect(storage.getItem).not.toHaveBeenCalled(); expect(storage.setItem).not.toHaveBeenCalled();
    });
});
