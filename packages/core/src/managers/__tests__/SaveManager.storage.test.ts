import { afterEach, describe, expect, it, vi } from 'vitest';

import type { SaveContext } from '../SaveManager';

import { captureSaveNarrative } from '../../runtime/saveNarrativeState';
import { DialogueCommandSchema, SchemaRegistry } from '../../schemas';
import { createDefaultSystemState } from '../../types';
import { SaveManager } from '../SaveManager';

vi.mock('../../runtime/saveNarrativeState', async importOriginal => ({ ...await importOriginal<object>(), captureSaveNarrative: vi.fn() }));
const originalDialogue = SchemaRegistry.schemas.dialogue;
afterEach(() => { SchemaRegistry.schemas.dialogue = originalDialogue; vi.clearAllMocks(); });

function fixture() {
    const command = { speaker: '', text: 'Exact', type: 'dialogue' };
    const continuation = { injectedCommands: [], nextIndex: 0, runtimeScript: [{ command, kind: 'original', originalIndex: 0 }], sourceFingerprint: 'exact' };
    const current = vi.fn(() => true);
    const payload = { history: [], items: [], state: { keep: true }, system: createDefaultSystemState(), version: 1 };
    vi.mocked(captureSaveNarrative).mockReturnValue({ continuation, current, index: 0, narrative: { audio: { sfx: [], version: 1 }, items: [], version: 1 }, payload, rollback: { frames: [], sources: [], units: [], version: 1 }, sceneName: 'A' } as never);
    const context = { getCurrentSceneName: () => 'A', getLastSavePoint: () => 0, getStateSnapshot: () => ({}), getSystemSnapshot: createDefaultSystemState, logInfo: vi.fn(), logWarn: vi.fn(), serializeItems: () => [] } satisfies SaveContext;
    const entries = new Map([['zerith_save_1', 'old']]);
    const storage = { getItem: (key: string) => entries.get(key), removeItem: vi.fn(), setItem: vi.fn((key: string, value: string) => { entries.set(key, value); }) };
    const manager = new SaveManager(context, storage);
    return { context, current, entries, manager, storage };
}

describe('SaveManager fresh write admission', () => {
    it('runs fresh schema callbacks before both writes and contains a post-success optional warning failure', () => {
        const h = fixture(), refine = vi.fn(() => true);
        SchemaRegistry.schemas.dialogue = DialogueCommandSchema.refine(refine);
        h.storage.setItem.mockImplementationOnce(() => { throw new DOMException('full', 'QuotaExceededError'); });
        vi.mocked(h.context.logWarn).mockImplementation(() => { throw new Error('Diagnostic failed.'); });
        expect(h.manager.save()).toEqual({ historyOmitted: true });
        expect(refine).toHaveBeenCalledTimes(3);
        expect(h.current).toHaveBeenCalledTimes(2);
        expect(JSON.parse(h.entries.get('zerith_save_1')!) as unknown).toHaveProperty('state', { keep: true });
        expect(JSON.parse(h.entries.get('zerith_save_1')!)).not.toHaveProperty('rollback');
        expect(h.context.logWarn).toHaveBeenCalledExactlyOnceWith('Earlier moments omitted because save storage is full.');
    });

    it.each(['owner', 'schema', 'destroy'])('refuses a retry when the failed provider changes %s', change => {
        const h = fixture();
        h.storage.setItem.mockImplementationOnce(() => {
            if (change === 'owner') h.current.mockReturnValue(false);
            if (change === 'schema') SchemaRegistry.schemas.dialogue = DialogueCommandSchema.refine(() => false);
            if (change === 'destroy') h.manager.destroy();
            throw new DOMException('full', 'QuotaExceededError');
        });
        expect(() => h.manager.save()).toThrow();
        expect(h.storage.setItem).toHaveBeenCalledTimes(1);
        expect(h.entries.get('zerith_save_1')).toBe('old');
    });
});
