import { Texture } from 'pixi.js';
import { describe, expect, it, vi } from 'vitest';

import type { SaveState } from '../managers/SaveManager';

import { Engine, type EngineDeps } from '../Engine';
import { BackgroundHandler } from '../handlers/BackgroundHandler';
import { EventBus } from '../managers/EventBus';
import { EvidenceManager } from '../managers/EvidenceManager';
import { FlowManager } from '../managers/FlowManager';
import { HistoryManager } from '../managers/HistoryManager';
import { SceneManager } from '../managers/SceneManager';
import { StateManager } from '../managers/StateManager';
import { createAssetManagerMock, createAudioManagerMock, createDisplayManagerMock, createLoggerMock } from '../test-utils/audioHarness';
import { createDefaultSystemState } from '../types';

async function fixture() {
    const assets = createAssetManagerMock();
    const display = createDisplayManagerMock();
    const events = new EventBus();
    const logger = createLoggerMock();
    const state = new StateManager(events);
    const scenes = new SceneManager({ assets, events, logger });
    scenes.loadScenes({ intro: [] }); await scenes.jumpToScene('intro');
    const flow = new FlowManager({ events, handlers: new Map(), logger, scenes });
    const background = new BackgroundHandler(assets, display, state, events); flow.registerHandler(background);
    const engine = new Engine({}, { animations: { clear: vi.fn() }, assets, audio: createAudioManagerMock(), display, events, flow, history: new HistoryManager(), input: {}, items: new EvidenceManager(),
        notifications: {}, overlay: {}, saves: {}, scenes, spritesheets: {}, startScreen: {}, state } as unknown as EngineDeps);
    const save: SaveState = { index: 0, meta: { savedAt: 1, sceneName: 'intro', slot: 1 }, saveSchemaVersion: 2, sceneName: 'intro', state: { restored: true }, system: { ...createDefaultSystemState(), background: 'saved.png' } };
    const loaded = vi.fn(); events.on('state:loaded', loaded);
    return { assets, background, display, engine, events, loaded, save, state };
}
async function flush() { for (let index = 0; index < 60; index++) await Promise.resolve(); }

describe('awaited Engine presentation restoration', () => {
    it('waits for the restored texture before notifying and avoids duplicate builtin redraw', async () => {
        const h = await fixture(); let finish!: (texture: Texture) => void;
        const load = vi.spyOn(h.assets, 'load').mockImplementation(() => new Promise(resolve => { finish = resolve; }));
        let completed = false;
        const pending = h.engine.applySaveState(h.save).then(() => { completed = true; });
        await flush();
        expect(h.state.state).toEqual({ restored: true }); expect(completed).toBe(false); expect(h.loaded).not.toHaveBeenCalled();
        finish(Texture.EMPTY); await pending;
        expect(h.display.layers.background.children).toHaveLength(1);
        expect(h.loaded).toHaveBeenCalledOnce(); expect(load).toHaveBeenCalledOnce();
        h.background.destroy();
    });

    it('does not let an older delayed restore redraw over a newer completed load', async () => {
        const h = await fixture(); let finish!: (texture: Texture) => void;
        const load = vi.spyOn(h.assets, 'load').mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })).mockResolvedValue(Texture.EMPTY);
        const old = h.engine.applySaveState(h.save).catch((error: unknown) => error);
        await flush();
        await h.engine.applySaveState({ ...h.save, state: { newer: true }, system: { ...h.save.system, background: 'newer.png' } });
        const current = h.display.layers.background.children[0];
        finish(Texture.EMPTY);
        const failure: unknown = await old;
        expect(failure).toBeInstanceOf(Error);
        expect((failure as Error).message).toContain('cancelled');
        expect(h.display.layers.background.children).toEqual([current]); expect(h.state.system.background).toBe('newer.png');
        expect(h.state.state).toEqual({ newer: true }); expect(load).toHaveBeenCalledTimes(2); expect(h.loaded).toHaveBeenCalledOnce();
        h.background.destroy();
    });

    it('reports a redraw failure explicitly while retaining all adopted narrative data', async () => {
        const h = await fixture(); vi.spyOn(h.assets, 'load').mockRejectedValue(new Error('Decode failed'));
        await expect(h.engine.applySaveState(h.save)).rejects.toThrow('Narrative state was restored');
        expect(h.state.state).toEqual({ restored: true }); expect(h.state.system.background).toBe('saved.png');
        expect(h.loaded).not.toHaveBeenCalled(); h.background.destroy();
    });
});
