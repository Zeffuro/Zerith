import { describe, expect, it, vi } from 'vitest';

import type { IStorageProvider } from '../../interfaces/providers';
import type { SaveState } from '../SaveManager';

import { Engine, type EngineDeps } from '../../Engine';
import { restoreEngineSave } from '../../restoreEngineSave';
import { createLoggerMock } from '../../test-utils/audioHarness';
import { createDefaultSystemState } from '../../types';
import { EventBus } from '../EventBus';
import { EvidenceManager } from '../EvidenceManager';
import { FlowManager } from '../FlowManager';
import { HistoryManager } from '../HistoryManager';
import { SaveManager } from '../SaveManager';
import { SceneManager } from '../SceneManager';
import { StateManager } from '../StateManager';

async function fixture() {
    const events = new EventBus();
    const logger = createLoggerMock();
    const warn = vi.spyOn(logger, 'warn');
    const preload = vi.fn(async () => {});
    const scenes = new SceneManager({ assets: { preloadSceneAssets: preload }, events, logger });
    scenes.loadScenes({ A: [{ speaker: '', text: 'Saved', type: 'dialogue' }] });
    await scenes.jumpToScene('A');
    const flow = new FlowManager({ events, handlers: new Map(), logger: logger, scenes });
    const primary = flow.captureSaveContinuation();
    const cyclic: Record<string, unknown> = {}; cyclic.self = cyclic;
    const continuation = { ...primary, provenance: cyclic } as unknown as typeof primary;
    const save: SaveState = { continuation, index: 0, meta: { savedAt: 0, sceneName: 'A', slot: 0 }, saveSchemaVersion: 2,
        sceneName: 'A', state: { restored: true }, system: createDefaultSystemState() };
    const stateManager = new StateManager(events);
    stateManager.set('current', true);
    const replaceState = vi.spyOn(stateManager, 'replaceState');
    const engine = new Engine({}, { animations: { clear: vi.fn() }, assets: { preloadSceneAssets: preload }, audio: { stopAll: vi.fn() }, display: {}, events, flow,
        history: new HistoryManager(), input: {}, items: new EvidenceManager(), notifications: {}, overlay: {}, saves: {}, scenes, spritesheets: {}, startScreen: {}, state: stateManager } as unknown as EngineDeps);
    engine.logger = logger;
    return { continuation, engine, events, flow, logger, preload, primary, replaceState, save, scenes, stateManager, warn };
}

describe('provenance at primary save boundaries', () => {
    it('persists the sanitized continuation rather than cloning the rejected cyclic optional input', async () => {
        const context = await fixture();
        const stored = new Map<string, string>();
        const storage: IStorageProvider = { getItem: key => stored.get(key), removeItem: key => { stored.delete(key); }, setItem: (key, value) => { stored.set(key, value); } };
        const manager = new SaveManager({ getCurrentSceneName: () => 'A', getFlowContinuation: () => context.continuation, getLastSavePoint: () => 0,
            getStateSnapshot: () => ({}), getSystemSnapshot: () => createDefaultSystemState(), logInfo: message => context.logger.info(message), logWarn: message => context.logger.warn(message),
            serializeItems: () => [] }, storage);
        expect(() => manager.save(0)).not.toThrow();
        const loaded = await manager.load(0);
        const primary = { ...context.primary };
        delete primary.provenance;
        expect(loaded?.continuation).toEqual(primary);
        expect(loaded?.continuation?.provenance).toBeUndefined();
        expect(context.warn).toHaveBeenCalledWith(expect.stringContaining('provenance'));
    });

    it.each(['cyclic', 'accessor'] as const)('sanitizes %s metadata before Engine restore cloning and still restores primary state', async kind => {
        const context = await fixture();
        const getter = vi.fn(() => { throw new Error('must not read'); });
        if (kind === 'accessor') Object.defineProperty(context.save.continuation, 'provenance', { enumerable: true, get: getter });
        const commit = vi.fn();
        await restoreEngineSave(context.engine, context.save, () => true, commit);
        expect(commit).toHaveBeenCalledTimes(1);
        expect(context.stateManager.state).toEqual(context.save.state);
        expect(context.stateManager.system).toEqual({ ...context.save.system, history: [] });
        expect(context.replaceState).not.toHaveBeenCalled();
        expect(getter).not.toHaveBeenCalled();
        expect(context.warn).toHaveBeenCalledWith(expect.stringContaining('provenance'));
    });

    it('preserves pending restore ownership and state when a newer operation supersedes a valid sidecar', async () => {
        const context = await fixture();
        context.save.continuation = context.primary;
        let release!: () => void;
        context.preload.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve; }));
        let current = true;
        const commit = vi.fn();
        const pending = restoreEngineSave(context.engine, context.save, () => current, commit);
        current = false; release();
        await expect(pending).rejects.toThrow(/cancelled/);
        expect(commit).not.toHaveBeenCalled();
        expect(context.replaceState).not.toHaveBeenCalled();
        expect(context.stateManager.state).toEqual({ current: true });
        expect(context.flow.isStarted).toBe(false);
    });

    it('keeps primary validation authoritative when optional metadata is also invalid', async () => {
        const context = await fixture();
        context.save.continuation!.nextIndex = -1;
        await expect(restoreEngineSave(context.engine, context.save, () => true, vi.fn())).rejects.toThrow(/continuation/);
        expect(context.replaceState).not.toHaveBeenCalled();
    });
});
