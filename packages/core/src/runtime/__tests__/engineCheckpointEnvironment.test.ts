import { describe, expect, it, vi } from 'vitest';

import type { EngineConfig } from '../../EngineConfig';
import type { SaveState } from '../../managers/SaveManager';

import { Engine, type EngineDeps } from '../../Engine';
import { DialogueHandler } from '../../handlers/DialogueHandler';
import { EventBus } from '../../managers/EventBus';
import { EvidenceManager } from '../../managers/EvidenceManager';
import { FlowManager } from '../../managers/FlowManager';
import { HistoryManager } from '../../managers/HistoryManager';
import { SceneManager } from '../../managers/SceneManager';
import { StateManager } from '../../managers/StateManager';
import { SchemaRegistry } from '../../schemas';
import { createAssetManagerMock, createAudioManagerMock, createDisplayManagerMock, createLoggerMock } from '../../test-utils/audioHarness';
import { createDefaultSystemState } from '../../types';
import { captureEngineCheckpointEnvironment, captureEngineRestoreOwner, isEngineRestoreRootCurrent } from '../engineRestoreOwnership';

class Storage {
    value = 'initial';
    getItem(): undefined { return; }
    removeItem(): void {}
    setItem(_key: string, value: string): void { this.value = value; }
}

async function fixture() {
    const assets = createAssetManagerMock(), audio = createAudioManagerMock(), display = createDisplayManagerMock(), events = new EventBus(), logger = createLoggerMock();
    const history = new HistoryManager(), items = new EvidenceManager(), state = new StateManager(events);
    const scenes = new SceneManager({ assets, events, logger }); scenes.loadOwnedContent({ intro: [{ speaker: '', text: 'Authored', type: 'dialogue' }] }); await scenes.jumpToScene('intro');
    const flow = new FlowManager({ events, handlers: new Map(), logger, scenes }); flow.registerHandler({ autoNext: false, execute: () => {}, type: 'dialogue' });
    const storage = new Storage(); const config: EngineConfig = { onSceneNavigation: () => 'execute', player: { title: 'Original' }, storage };
    const animations = { clear: vi.fn() }, spritesheets = { setResolver: vi.fn() };
    const engine = new Engine(config, { animations, assets, audio, display, events, flow, history, input: {}, items, notifications: {}, overlay: {}, saves: {}, scenes, spritesheets, startScreen: {}, state } as unknown as EngineDeps);
    engine.manifest = { characters: { guide: { displayName: 'Guide', name: 'guide', poses: { normal: 'normal.png' } } } };
    return { animations, assets, audio, config, display, engine, events, flow, history, items, scenes, state, storage };
}

describe('native checkpoint Engine environment', () => {
    it.each(['resolver', 'manifest', 'manager', 'config', 'destroyed'] as const)('retires captured frames after %s replacement', async change => {
        const h = await fixture(); const environment = captureEngineCheckpointEnvironment(h.engine);
        switch (change) {
        case 'config': {
        h.engine.config = { ...h.config };
        break;
        }
        case 'manager': {
        Reflect.set(h.engine, 'assets', createAssetManagerMock());
        break;
        }
        case 'manifest': {
        h.engine.manifest = {};
        break;
        }
        case 'resolver': {
        h.engine.assetResolver = value => `new/${value}`;
        break;
        }
        default: { Reflect.set(h.engine, 'destroyed', true);
        }
        }
        expect(environment.current()).toBe(false); h.flow.destroy();
    });

    it.each(['manifest', 'config', 'callback', 'storage'] as const)('detects nested authored %s changes without freezing caller data', async change => {
        const h = await fixture(); const environment = captureEngineCheckpointEnvironment(h.engine);
        switch (change) {
        case 'callback': {
        h.config.onSceneNavigation = () => 'skip';
        break;
        }
        case 'config': {
        h.config.player!.title = 'Changed';
        break;
        }
        case 'manifest': {
        (h.engine.manifest.characters as Record<string, { poses: Record<string, string> }>).guide.poses.normal = 'changed.png';
        break;
        }
        default: { h.config.storage = new Storage();
        }
        }
        expect(environment.current()).toBe(false); expect(Object.isFrozen(h.config)).toBe(false); h.flow.destroy();
    });

    it('keeps narrative progress, operation sequence, controller initialization and live preferences outside the environment', async () => {
        const h = await fixture(); const environment = captureEngineCheckpointEnvironment(h.engine);
        const operation = captureEngineRestoreOwner(h.engine);
        h.state.set('route', 'new'); h.state.setPersistent('global', 'keep'); h.history.push('', 'New'); h.state.system.dialogue = { speaker: '', text: 'New' };
        h.audio.bgmVolume = 0.25; h.engine.theme.fontSize = 36; h.storage.value = 'new persisted contents';
        const dialogue = new DialogueHandler(h.assets, h.animations as never, h.audio, h.display, h.events, h.flow, h.history, createLoggerMock(), h.state, {});
        dialogue.setTypewriterSpeed(0); dialogue.setTextSize(36);
        h.engine.setAutoAdvance(100); h.engine.stop(); const checkpoints = h.engine.checkpoints;
        expect(environment.current()).toBe(true); expect(isEngineRestoreRootCurrent(operation)).toBe(false);
        checkpoints.destroy(); dialogue.destroy(); h.flow.destroy();
    });

    it('binds handler registration identity while allowing normal execution and mutable handler epochs', async () => {
        const h = await fixture(); const environment = captureEngineCheckpointEnvironment(h.engine);
        h.engine.start(); for (let index = 0; index < 60; index++) await Promise.resolve();
        expect(environment.current()).toBe(true);
        const handler = h.flow.getHandler('dialogue')!; h.flow.registerHandler(handler);
        expect(environment.current()).toBe(false); h.flow.destroy();
    });

    it('does not call callback functions, storage getters, or inherited JSON hooks while proving the environment', async () => {
        const h = await fixture(); const callback = vi.fn(); const getter = vi.fn();
        Object.defineProperty(h.config, 'toJSON', { configurable: true, enumerable: true, value: callback });
        Object.defineProperty(h.storage, 'privateData', { configurable: true, enumerable: true, get: getter });
        const before = Object.getOwnPropertyDescriptor(Object.prototype, 'toJSON');
        Object.defineProperty(Object.prototype, 'toJSON', { configurable: true, value: callback });
        try {
            const environment = captureEngineCheckpointEnvironment(h.engine), operation = captureEngineRestoreOwner(h.engine);
            expect(environment.current()).toBe(true); expect(isEngineRestoreRootCurrent(operation)).toBe(true);
            expect(callback).not.toHaveBeenCalled(); expect(getter).not.toHaveBeenCalled();
        } finally { if (before) Object.defineProperty(Object.prototype, 'toJSON', before); else Reflect.deleteProperty(Object.prototype, 'toJSON'); h.flow.destroy(); }
    });

    it('refuses config accessors at capture and retirement without invoking them', async () => {
        const h = await fixture(); const environment = captureEngineCheckpointEnvironment(h.engine); const getter = vi.fn(() => 'Changed');
        Object.defineProperty(h.config.player!, 'title', { configurable: true, enumerable: true, get: getter });
        expect(environment.current()).toBe(false); expect(() => captureEngineCheckpointEnvironment(h.engine)).toThrow(/own data/); expect(getter).not.toHaveBeenCalled(); h.flow.destroy();
    });

    it.each([() => {}, [], new Map()])('requires a plain top-level configuration rather than %s', async value => {
        const h = await fixture(); Reflect.set(h.engine, 'config', value);
        expect(() => captureEngineCheckpointEnvironment(h.engine)).toThrow(/plain/); h.flow.destroy();
    });

    it.each(['own override', 'prototype override'] as const)('retires constructor-bound Engine methods after %s without invoking replacements', async kind => {
        const h = await fixture(); const environment = captureEngineCheckpointEnvironment(h.engine), operation = captureEngineRestoreOwner(h.engine);
        const replacement = vi.fn(); const target = kind === 'own override' ? h.engine : Engine.prototype;
        const before = Object.getOwnPropertyDescriptor(target, 'resolveText');
        Object.defineProperty(target, 'resolveText', { configurable: true, value: replacement });
        try {
            expect(environment.current()).toBe(false); expect(isEngineRestoreRootCurrent(operation)).toBe(false);
            expect(() => captureEngineCheckpointEnvironment(h.engine)).toThrow(/implementation/); expect(replacement).not.toHaveBeenCalled();
        } finally { if (before) Object.defineProperty(target, 'resolveText', before); else Reflect.deleteProperty(target, 'resolveText'); h.flow.destroy(); }
    });

    it.each(['cycle', 'class', 'nonfinite', 'depth', 'nodes', 'bytes'] as const)('bounds and refuses unsupported %s configuration', async kind => {
        const h = await fixture();
        let value: unknown;
        switch (kind) {
        case 'bytes': {
        value = '🙂'.repeat(8_388_608);
        break;
        }
        case 'class': {
        value = new Map();
        break;
        }
        case 'cycle': { const cyclic: { self?: unknown } = {}; cyclic.self = cyclic; value = cyclic; 
        break;
        }
        case 'nodes': {
        value = Array.from({ length: 500_001 }, () => 0);
        break;
        }
        case 'nonfinite': {
        value = Number.POSITIVE_INFINITY;
        break;
        }
        default: { value = {}; for (let index = 0; index < 66; index++) value = { value }; }
        }
        Object.defineProperty(h.config, 'extra', { configurable: true, enumerable: true, value });
        expect(() => captureEngineCheckpointEnvironment(h.engine)).toThrow(/finite|plain|limits|budget/); h.flow.destroy();
    });

    it.each(['preload', 'fresh schema'] as const)('rejects nested configuration mutation during %s before model adoption', async boundary => {
        const original = SchemaRegistry.get('dialogue')!; let armed = false; let h: Awaited<ReturnType<typeof fixture>> | undefined;
        SchemaRegistry.register('dialogue', original.refine(() => { if (armed && h) { armed = false; h.config.player!.title = 'Changed'; } return true; }));
        try {
            h = await fixture(); h.state.set('current', true); h.engine.start(); for (let index = 0; index < 60; index++) await Promise.resolve();
            let calls = 0;
            vi.spyOn(h.assets, 'preloadSceneAssets').mockImplementation(() => {
                if (++calls === 2) { if (boundary === 'preload') h!.config.player!.title = 'Changed'; else armed = true; }
                return Promise.resolve();
            });
            const save: SaveState = { index: 0, meta: { savedAt: 0, sceneName: 'intro', slot: 1 }, saveSchemaVersion: 2, sceneName: 'intro', state: { target: true }, system: { ...createDefaultSystemState(), background: 'saved.png' } };
            await expect(h.engine.applySaveState(save)).rejects.toThrow(/ownership|cancelled|changed/);
            expect(calls).toBe(2); expect(h.state.state).toEqual({ current: true });
        } finally { h?.flow.destroy(); SchemaRegistry.register('dialogue', original); }
    });
});
