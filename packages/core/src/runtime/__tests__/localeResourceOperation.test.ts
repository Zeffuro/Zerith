import { describe, expect, it, vi } from 'vitest';

import { Engine, type EngineDeps } from '../../Engine';
import { AnimationManager } from '../../managers/AnimationManager';
import { AssetManager } from '../../managers/AssetManager';
import { EventBus } from '../../managers/EventBus';
import { EvidenceManager } from '../../managers/EvidenceManager';
import { FlowManager } from '../../managers/FlowManager';
import { HistoryManager } from '../../managers/HistoryManager';
import { SceneManager } from '../../managers/SceneManager';
import { SpritesheetManager } from '../../managers/SpritesheetManager';
import { StateManager } from '../../managers/StateManager';
import { SchemaRegistry } from '../../schemas';
import { createAudioManagerMock, createDisplayManagerMock, createLoggerMock } from '../../test-utils/audioHarness';
import { createDefaultSystemState } from '../../types';
import { captureEngineCheckpointEnvironment, captureEngineRestoreOwner, isEngineRestoreOwnerCurrent, isEngineRestoreRootCurrent } from '../engineRestoreOwnership';
import { commitJointModelRestore } from '../jointModelRestore';
import { prepareNarrativeSaveRestore } from '../narrativeModelRestore';
import { createRuntimeLocalization } from '../presentationLocalization';

async function fixture() {
    const audio = createAudioManagerMock(), events = new EventBus(), logger = createLoggerMock(), sheets = new SpritesheetManager();
    const animations = new AnimationManager(), assets = new AssetManager(audio, sheets), history = new HistoryManager(), items = new EvidenceManager(), state = new StateManager(events);
    const scenes = new SceneManager({ assets, events, logger }); scenes.loadOwnedContent({ A: [{ speaker: '', text: 'Current', type: 'dialogue' }], B: [{ speaker: '', text: 'Target', type: 'dialogue' }] }); await scenes.jumpToScene('A');
    state.set('route', 'current'); state.setPersistent('global', 'keep'); history.push('', 'Current');
    const flow = new FlowManager({ events, handlers: new Map(), logger, scenes }); flow.registerHandler({ autoNext: false, execute: () => {}, type: 'dialogue' });
    flow.start(); for (let index = 0; index < 40; index++) await Promise.resolve();
    const engine = new Engine({}, { animations, assets, audio, display: createDisplayManagerMock(), events, flow, history, input: {}, items, notifications: {}, overlay: {}, saves: {}, scenes, spritesheets: sheets, startScreen: {}, state } as unknown as EngineDeps);
    return { animations, assets, engine, flow, history, items, scenes, scope: { flow, history, items, scene: scenes, state }, sheets, state };
}

describe('locale resource native operation ownership', () => {
    it.each(['asset-image', 'asset-url', 'sheet-image', 'sheet-url', 'prototype'] as const)('refuses fresh-schema %s replacement before adopting any narrative model', async change => {
        const h = await fixture(), original = SchemaRegistry.get('dialogue')!; let armed = false;
        SchemaRegistry.register('dialogue', original.refine(() => {
            if (armed) {
                armed = false;
                if (change === 'asset-image') h.assets.setImageResolver(url => `new/${url}`);
                if (change === 'asset-url') h.assets.setResolver(url => `new/${url}`);
                if (change === 'sheet-image') h.sheets.setImageResolver(url => `new/${url}`, () => 'same');
                if (change === 'sheet-url') h.sheets.setResolver(url => `new/${url}`);
                if (change === 'prototype') vi.spyOn(AssetManager.prototype, 'loadTexture').mockResolvedValue({});
            }
            return true;
        }));
        try {
            const before = h.flow.currentPresentationContext;
            const proof = captureEngineRestoreOwner(h.engine);
            expect(isEngineRestoreRootCurrent(proof), 'initial Root proof').toBe(true);
            expect(isEngineRestoreOwnerCurrent(proof), 'initial presenter proof').toBe(true);
            const plan = await prepareNarrativeSaveRestore(h.scope, 'B', 0, undefined, { history: [], items: [], state: { route: 'new' }, system: createDefaultSystemState(), version: 1 }, h.engine);
            armed = true;
            expect(() => commitJointModelRestore(h.scenes, h.flow, plan)).toThrow(/ownership/);
            expect(h.scenes.currentSceneName).toBe('A'); expect(h.flow.currentPresentationContext).toBe(before);
            expect(h.state.state).toEqual({ route: 'current' }); expect(h.state.persistentState).toEqual({ global: 'keep' });
            expect(h.history.getAll().map(entry => entry.text)).toEqual(['Current']); expect(h.items.getAll()).toEqual([]);
        } finally { vi.restoreAllMocks(); SchemaRegistry.register('dialogue', original); h.flow.destroy(); h.animations.destroy(); h.assets.destroy(); h.sheets.destroy(); }
    });

    it('keeps live locale choices outside operation/frame pointer proofs while new configurations retire operations only', async () => {
        const h = await fixture();
        const localization = createRuntimeLocalization({ locales: { en: { locale: 'en', namespaces: {} }, fr: { locale: 'fr', namespaces: {} } }, profiles: { fr: { images: { 'image.png': 'fr.png' } } } });
        h.assets.setImageResolver(url => localization.resources.image(url), () => localization.resources.key());
        const environment = captureEngineCheckpointEnvironment(h.engine), owner = captureEngineRestoreOwner(h.engine);
        localization.setSelection({ kind: 'locale', locale: 'fr' });
        expect(isEngineRestoreRootCurrent(owner)).toBe(true); expect(environment.current()).toBe(true);
        h.assets.setImageResolver(url => url);
        expect(isEngineRestoreRootCurrent(owner)).toBe(false); expect(environment.current()).toBe(true);
        h.flow.destroy(); h.animations.destroy(); h.assets.destroy(); h.sheets.destroy();
    });
});
