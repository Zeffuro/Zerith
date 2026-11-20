import { describe, expect, it, vi } from 'vitest';

import type { SaveState } from '../managers/SaveManager';

import { Engine, type EngineDeps } from '../Engine';
import { EventBus } from '../managers/EventBus';
import { EvidenceManager } from '../managers/EvidenceManager';
import { FlowManager } from '../managers/FlowManager';
import { HistoryManager } from '../managers/HistoryManager';
import { SceneManager } from '../managers/SceneManager';
import { StateManager } from '../managers/StateManager';
import { SchemaRegistry } from '../schemas';
import { createDefaultSystemState } from '../types';

async function fixture() {
    const events = new EventBus();
    const preload = vi.fn(async () => {});
    const logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn() };
    const scenes = new SceneManager({ assets: { preloadSceneAssets: preload }, events, logger });
    scenes.loadOwnedContent({ current: [{ speaker: '', text: 'Current', type: 'dialogue' }], target: [{ speaker: '', text: 'Target', type: 'dialogue' }] });
    await scenes.jumpToScene('current');
    preload.mockClear();
    const state = new StateManager(events); state.set('current', true); state.setPersistent('global', true);
    const items = new EvidenceManager();
    items.loadDefinitions({ letter: { description: 'Original', name: 'Letter', opened: false, type: 'evidence' } });
    items.add('letter'); items.update('letter', { opened: true });
    const history = new HistoryManager(); history.push('', 'Current');
    const flow = new FlowManager({ events, handlers: new Map(), logger: logger as never, scenes });
    const execute = vi.fn(); const reset = vi.fn();
    flow.registerHandler({ autoNext: false, execute, reset, type: 'dialogue' });
    flow.start(); for (let index = 0; index < 30; index++) await Promise.resolve();
    const stopAll = vi.fn(); const clearLayers = vi.fn();
    const engine = new Engine({}, { animations: { clear: vi.fn() }, assets: { preloadSceneAssets: preload, setResolver: vi.fn() }, audio: { stopAll }, display: { clearLayers },
        events, flow, history, input: { detach: vi.fn() }, items, notifications: {}, overlay: {}, saves: {}, scenes, spritesheets: { setResolver: vi.fn() }, startScreen: {}, state } as unknown as EngineDeps);
    const save: SaveState = { index: 0, meta: { savedAt: 1, sceneName: 'target', slot: 1 }, saveSchemaVersion: 2, sceneName: 'target', state: { restored: true }, system: createDefaultSystemState() };
    return { clearLayers, engine, events, execute, flow, history, items, preload, reset, save, scenes, state, stopAll };
}

describe('whole Engine narrative adoption', () => {
    it('commits all narrative models before cleanup can change a closed-over schema predicate', async () => {
        const original = SchemaRegistry.get('dialogue')!;
        let valid = true;
        SchemaRegistry.register('dialogue', original.refine(() => valid));
        try {
            const h = await fixture(); h.stopAll.mockImplementation(() => { valid = false; });
            await h.engine.applySaveState(h.save);
            expect(h.state.state).toEqual({ restored: true });
            expect(h.items.getAll()).toEqual([]); expect(h.history.length).toBe(0);
            expect(h.scenes.currentSceneName).toBe('target');
            expect(h.state.persistentState).toEqual({ global: true });
            expect(h.stopAll).toHaveBeenCalledOnce();
        } finally { SchemaRegistry.register('dialogue', original); }
    });

    it('leaves every model intact when fresh commit validation rejects after asset preparation', async () => {
        const original = SchemaRegistry.get('dialogue')!;
        let valid = true;
        SchemaRegistry.register('dialogue', original.refine(() => valid));
        try {
            const h = await fixture(); h.save.system.background = 'saved.png';
            h.preload.mockImplementationOnce(async () => {}).mockImplementationOnce(() => { valid = false; return Promise.resolve(); });
            await expect(h.engine.applySaveState(h.save)).rejects.toThrow();
            expect(h.state.state).toEqual({ current: true }); expect(h.history.length).toBe(1);
            expect(h.items.get('letter')?.opened).toBe(true); expect(h.scenes.currentSceneName).toBe('current');
            expect(h.clearLayers).not.toHaveBeenCalled(); expect(h.reset).not.toHaveBeenCalled(); expect(h.stopAll).not.toHaveBeenCalled();
        } finally { SchemaRegistry.register('dialogue', original); }
    });

    it.each(['resolver', 'manifest', 'nestedManifest'] as const)('rejects %s mutation by a fresh schema callback before any model adoption', async kind => {
        const original = SchemaRegistry.get('dialogue')!;
        let armed = false;
        let engine: Engine | undefined;
        SchemaRegistry.register('dialogue', original.refine(() => {
            if (armed && engine) {
                armed = false;
                if (kind === 'resolver') engine.assetResolver = value => `new/${value}`;
                else if (kind === 'manifest') engine.setManifest({ title: 'New source' });
                else engine.manifest.title = 'Edited source';
            }
            return true;
        }));
        try {
            const h = await fixture(); engine = h.engine; engine.setManifest({ title: 'Old source' });
            h.save.system.background = 'saved.png';
            h.preload.mockImplementationOnce(async () => {}).mockImplementationOnce(() => { armed = true; return Promise.resolve(); });
            await expect(engine.applySaveState(h.save)).rejects.toThrow();
            expect(h.state.state).toEqual({ current: true }); expect(h.history.length).toBe(1);
            expect(h.scenes.currentSceneName).toBe('current'); expect(h.items.get('letter')?.opened).toBe(true);
            expect(h.stopAll).not.toHaveBeenCalled();
        } finally { SchemaRegistry.register('dialogue', original); }
    });

    it('reports a presentation cleanup failure after adopting a coherent model, without clearing it', async () => {
        const h = await fixture(); h.stopAll.mockImplementation(() => { throw new Error('Backend failed'); });
        await expect(h.engine.applySaveState(h.save)).rejects.toThrow('Narrative state was restored');
        expect(h.state.state).toEqual({ restored: true }); expect(h.history.length).toBe(0);
        expect(h.items.getAll()).toEqual([]); expect(h.scenes.currentSceneName).toBe('target');
        expect(h.clearLayers).toHaveBeenCalledOnce();
    });
});
