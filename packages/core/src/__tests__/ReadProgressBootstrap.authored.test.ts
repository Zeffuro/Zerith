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

    it('uses the host default for saves and read progress when there is no configured override', async () => {
        const defaultStorage = { getItem: vi.fn(), removeItem: vi.fn(), setItem: vi.fn<(key: string, value: string) => void>() };
        const storage = { getItem: vi.fn(), removeItem: vi.fn(), setItem: vi.fn<(key: string, value: string) => void>() };
        const common = { authoredReadStorageKey: 'project:authored', canvas: {} as HTMLCanvasElement, defaultStorage };
        const reference = { lineId: 'line', unit: { kind: 'scene' as const, name: 'scene' } };
        const fallback = await bootstrapEngine(common);
        const override = await bootstrapEngine({ ...common, config: { storage } });
        try {
            expect(fallback.config.storage).toBeUndefined();
            expect(override.config.storage).toBe(storage);
            fallback.saves.deleteSlot(1);
            override.saves.deleteSlot(2);
            fallback.readProgress.markReadAuthored!(reference);
            override.readProgress.markReadAuthored!(reference);
            expect(defaultStorage.removeItem.mock.calls).toEqual([['zerith_save_1']]);
            expect(storage.removeItem.mock.calls).toEqual([['zerith_save_2']]);
            expect(defaultStorage.setItem.mock.calls.map(([key]) => key)).toEqual(['project:authored']);
            expect(storage.setItem.mock.calls.map(([key]) => key)).toEqual(['project:authored']);
        } finally { fallback.destroy(); override.destroy(); }
    });
});
