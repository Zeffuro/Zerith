import { Sprite, Texture } from 'pixi.js';
import { describe, expect, it, vi } from 'vitest';

import type { SaveState } from '../managers/SaveManager';

import { Engine, type EngineDeps } from '../Engine';
import { BackgroundHandler } from '../handlers/BackgroundHandler';
import { DialogueHandler } from '../handlers/DialogueHandler';
import { SpriteHandler } from '../handlers/SpriteHandler';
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

describe('awaited restore independent ownership probes', () => {
    it('refuses a delayed background draw after Engine.stop cancels the operation', async () => {
        const h = await fixture(); let finish!: (texture: Texture) => void;
        vi.spyOn(h.assets, 'load').mockImplementation(() => new Promise(resolve => { finish = resolve; }));
        const pending = h.engine.applySaveState(h.save).catch((error: unknown) => error);
        await flush(); h.engine.stop(); h.state.system.background = 'after-stop.png';
        finish(Texture.EMPTY); const result = await pending;
        expect(result).toBeInstanceOf(Error); expect((result as Error).message).toContain('cancelled');
        expect(h.state.system.background).toBe('after-stop.png');
        expect(h.display.layers.background.children).toHaveLength(0); h.background.destroy();
    });

    it('refuses replaced background dependencies during the pending texture load', async () => {
        const h = await fixture(); let finish!: (texture: Texture) => void;
        vi.spyOn(h.assets, 'load').mockImplementation(() => new Promise(resolve => { finish = resolve; }));
        const pending = h.engine.applySaveState(h.save).catch((error: unknown) => error);
        await flush(); const replacement = new StateManager(h.events); replacement.system.background = 'replacement.png';
        Reflect.set(h.background, 'state', replacement);
        finish(Texture.EMPTY); const result = await pending;
        expect(result).toBeInstanceOf(Error); expect(replacement.system.background).toBe('replacement.png');
        expect(h.display.layers.background.children).toHaveLength(0); h.background.destroy();
    });

    it('refuses a delayed sprite draw and state write after Engine.stop', async () => {
        const h = await fixture(); let finish!: (texture: Texture) => void;
        const sprite = new SpriteHandler(h.assets, h.display, h.events, createLoggerMock(), {} as never, h.state, () => ({}));
        h.engine.flow.registerHandler(sprite);
        vi.spyOn(h.assets, 'load').mockImplementation(() => new Promise(resolve => { finish = resolve; }));
        const save = { ...h.save, system: { ...h.save.system, background: undefined, sprites: { actor: { assetUrl: 'saved.png', x: 1, y: 2 } } } };
        const pending = h.engine.applySaveState(save).catch((error: unknown) => error);
        await flush(); h.engine.stop(); h.state.system.sprites = {};
        finish(Texture.EMPTY); const result = await pending;
        expect(result).toBeInstanceOf(Error); expect(h.state.system.sprites).toEqual({});
        expect(h.display.layers.sprites.children).toHaveLength(0); sprite.destroy(); h.background.destroy();
    });

    it('refuses a delayed restored dialogue portrait draw after Engine.stop', async () => {
        const h = await fixture(); let finish!: (texture: Texture) => void;
        const dialogue = new DialogueHandler(h.assets, {} as never, createAudioManagerMock(), h.display, h.events, h.engine.flow,
            h.engine.history, createLoggerMock(), h.state, {});
        h.engine.flow.registerHandler(dialogue);
        vi.spyOn(h.assets, 'load').mockImplementation(() => new Promise(resolve => { finish = resolve; }));
        const save = { ...h.save, system: { ...h.save.system, background: undefined, dialogue: { portraitUrl: 'saved.png', speaker: 'Saved', text: 'Saved' } } };
        const pending = h.engine.applySaveState(save).catch((error: unknown) => error);
        await flush(); const portrait = h.display.layers.sprites.children[0] as Sprite;
        const before = portrait.texture; h.engine.stop();
        finish(Texture.WHITE); const result = await pending;
        expect(result).toBeInstanceOf(Error); expect(portrait.texture).toBe(before);
        dialogue.destroy(); h.background.destroy();
    });
});

