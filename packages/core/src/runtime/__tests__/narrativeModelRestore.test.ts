import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@pixi/sound', async () => { const { createPixiSoundMock } = await import('../../test-utils/pixiSoundMock'); return { sound: createPixiSoundMock() }; });

import type { BaseCommand } from '../../types';

import { BgmHandler } from '../../handlers/BgmHandler';
import { SfxHandler } from '../../handlers/SfxHandler';
import { getBuiltinStoryAudioCheckpoint } from '../../managers/audio/StoryAudioCheckpoint';
import { AudioManager } from '../../managers/AudioManager';
import { EventBus } from '../../managers/EventBus';
import { EvidenceManager } from '../../managers/EvidenceManager';
import { sourceFingerprint } from '../../managers/flowContinuation';
import { FlowManager } from '../../managers/FlowManager';
import { HistoryManager } from '../../managers/HistoryManager';
import { SceneManager } from '../../managers/SceneManager';
import { StateManager } from '../../managers/StateManager';
import { SchemaRegistry } from '../../schemas';
import { createAssetManagerMock, createLoggerMock } from '../../test-utils/audioHarness';
import { captureEngineRestoreOwner, isEngineRestoreOwnerCurrent, isEngineRestoreRootCurrent, registerEngineRestoreOwner } from '../engineRestoreOwnership';
import { commitJointModelRestore } from '../jointModelRestore';
import { snapshotNarrativePayload } from '../narrativeCheckpointPayload';
import { prepareNarrativeCheckpointRestore, prepareNarrativeSaveRestore } from '../narrativeModelRestore';
import { captureNarrativeParticipants, prepareNarrativeParticipants } from '../narrativeRestoreRegistry';
import { registerPresentationRestoreOwner } from '../presentationRestoreOwnership';

const line = (text: string): BaseCommand => ({ speaker: '', text, type: 'dialogue' });
async function fixture(preloadSceneAssets = (commands: BaseCommand[]) => { void commands; return Promise.resolve(); }) {
    const events = new EventBus(), logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn() };
    const scenes = new SceneManager({ assets: { preloadSceneAssets }, events, logger });
    const script = [line('Target line'), line('Target tail')]; scenes.loadOwnedContent({ A: [line('Current line')], B: script }); await scenes.jumpToScene('A');
    const flow = new FlowManager({ events, handlers: new Map(), logger: logger as never, scenes });
    const execute = vi.fn(); flow.registerHandler({ autoNext: false, execute, type: 'dialogue' }); flow.start(); for (let index = 0; index < 30; index++) await Promise.resolve();
    const state = new StateManager(events); state.set('current', true); state.setPersistent('global', true);
    const items = new EvidenceManager(); items.loadDefinitions({ letter: { description: 'Definition', name: 'Letter', type: 'evidence' } }); items.add('letter'); items.update('letter', { opened: true });
    const history = new HistoryManager(1); history.deserialize([{ speaker: 'Old', text: 'Old row', timestamp: 1 }]);
    const scope = { flow, history, items, scene: scenes, state };
    const continuation = { injectedCommands: [], nextIndex: 1, replay: { command: script[0], kind: 'dialogue' as const }, runtimeScript: script.map((command, originalIndex) => ({ command, kind: 'original' as const, originalIndex })), sourceFingerprint: sourceFingerprint(script, []) };
    return { continuation, events, execute, flow, history, items, scenes, scope, state };
}
function payload() { return { history: [{ readState: { lineId: 'stable', namespace: 'macro', wasRead: false }, speaker: 'Saved', text: 'Saved row', timestamp: 2 }],
    items: [{ description: 'Saved payload', id: 'letter', name: 'Saved letter', opaque: { step: 0, type: 'for' }, type: 'profile' }], state: { restored: true }, system: { items: [], sprites: {}, weather: {} }, version: 1 }; }
afterEach(() => vi.restoreAllMocks());

describe('registered narrative model restoration', () => {
    it('keeps all five models unchanged when a fresh schema closure rejects the primary', async () => {
        const context = await fixture(), previous = SchemaRegistry.get('dialogue')!; let valid = true;
        SchemaRegistry.register('dialogue', previous.refine(() => valid));
        try {
            const plan = await prepareNarrativeSaveRestore(context.scope, 'B', 0, context.continuation, payload());
            const history = context.history.serialize(), inventory = context.items.captureState(), presentation = context.flow.currentPresentationContext; valid = false;
            expect(() => commitJointModelRestore(context.scenes, context.flow, plan)).toThrow(/fresh validation/);
            expect(context.scenes.currentSceneName).toBe('A'); expect(context.flow.currentPresentationContext).toBe(presentation);
            expect(context.state.state).toEqual({ current: true }); expect(context.items.captureState()).toEqual(inventory); expect(context.history.serialize()).toEqual(history);
        } finally { SchemaRegistry.register('dialogue', previous); }
    });

    it('refuses before every adoption when a refinement mutates an exposed item payload', async () => {
        const context = await fixture(), previous = SchemaRegistry.get('dialogue')!; let mutate: (() => void) | undefined;
        SchemaRegistry.register('dialogue', previous.refine(() => { const callback = mutate; mutate = undefined; callback?.(); return true; }));
        try {
            const plan = await prepareNarrativeSaveRestore(context.scope, 'B', 0, context.continuation, payload());
            mutate = () => { context.items.get('letter')!.opened = 'callback mutation'; };
            expect(() => commitJointModelRestore(context.scenes, context.flow, plan)).toThrow(/ownership/);
            expect(context.scenes.currentSceneName).toBe('A'); expect(context.state.state).toEqual({ current: true }); expect(context.history.getAll()[0].text).toBe('Old row');
            expect(context.items.get('letter')?.opened).toBe('callback mutation');
        } finally { SchemaRegistry.register('dialogue', previous); }
    });

    it('adopts state/full inventory/history without callbacks and preserves persistent progress', async () => {
        const context = await fixture(); const plan = await prepareNarrativeSaveRestore(context.scope, 'B', 0, context.continuation, payload());
        const emit = vi.spyOn(context.events, 'emit'); context.execute.mockClear(); const commit = vi.spyOn(context.items, 'commitStateRestore'), deserialize = vi.spyOn(context.history, 'deserialize'), replace = vi.spyOn(context.state, 'replaceState');
        commitJointModelRestore(context.scenes, context.flow, plan);
        expect(context.scenes.currentSceneName).toBe('B'); expect(context.state.state).toEqual({ restored: true }); expect(context.state.persistentState).toEqual({ global: true });
        expect(context.items.get('letter')).toMatchObject({ name: 'Saved letter', opaque: { step: 0, type: 'for' }, type: 'profile' });
        expect(context.history.getAll()).toEqual(payload().history); expect(context.state.system.history).toEqual(payload().history); expect(context.state.system.items).toEqual(['letter']);
        expect(emit).not.toHaveBeenCalled(); expect(context.execute).not.toHaveBeenCalled(); expect(replace).not.toHaveBeenCalled(); expect(commit).not.toHaveBeenCalled(); expect(deserialize).not.toHaveBeenCalled();
        context.items.update('letter', { name: 'Still mutable' }); expect(context.items.get('letter')?.name).toBe('Still mutable');
    });

    it('uses the checkpoint native handle while retaining earlier source history', async () => {
        const context = await fixture(); const source = context.flow.captureContinuationCheckpoint();
        const plan = await prepareNarrativeCheckpointRestore(context.scope, source, payload()); commitJointModelRestore(context.scenes, context.flow, plan);
        expect(context.flow.isContinuationCheckpointCurrent(source)).toBe(true); expect(context.state.state).toEqual({ restored: true });
        await context.flow.playNext(); expect(context.flow.captureSaveContinuation().replay?.command.text).toBe('Current line');
    });
    it.each(['state', 'history', 'capacity', 'definitions', 'membership'] as const)('retires every model before adoption after a callback changes %s', async kind => {
        const context = await fixture(), previous = SchemaRegistry.get('dialogue')!; let mutate: (() => void) | undefined;
        SchemaRegistry.register('dialogue', previous.refine(() => { const callback = mutate; mutate = undefined; callback?.(); return true; }));
        try {
            const plan = await prepareNarrativeSaveRestore(context.scope, 'B', 0, context.continuation, payload());
            mutate = () => {
                if (kind === 'state') context.state.state.current = 'in-place';
                if (kind === 'history') (context.history.getAll()[0] as { text: string }).text = 'in-place';
                if (kind === 'capacity') Object.defineProperty(context.history, '_maxEntries', { value: 2, writable: true });
                if (kind === 'definitions') context.items.loadDefinitions({ letter: { description: '', name: 'New definition', type: 'evidence' } });
                if (kind === 'membership') (context.items as unknown as { definitions: Map<string, unknown> }).definitions.delete('letter');
            };
            expect(() => commitJointModelRestore(context.scenes, context.flow, plan)).toThrow(/ownership/);
            expect(context.scenes.currentSceneName).toBe('A'); expect(context.flow.currentPresentationContext?.executionScene).toBe('A'); expect(context.state.state.restored).toBeUndefined();
            expect(context.items.get('letter')?.name).toBe('Letter');
        } finally { SchemaRegistry.register('dialogue', previous); }
    });

    it('keeps legacy IDs/defaults/history capacity compatible and defers unknown-ID diagnostics', async () => {
        const context = await fixture();
        const legacy = { history: [{ speaker: 'Older', text: 'Drop by capacity', timestamp: 2 }, ...payload().history], state: { legacy: true }, system: { items: ['letter', 'missing', 'letter'] }, version: 1 };
        const plan = await prepareNarrativeSaveRestore(context.scope, 'B', 0, context.continuation, legacy); const receipt = commitJointModelRestore(context.scenes, context.flow, plan);
        expect(context.state.system.sprites).toEqual({}); expect(context.state.system.weather).toEqual({}); expect(context.state.system.items).toEqual(['letter']);
        expect(context.items.get('letter')).toMatchObject({ name: 'Letter', type: 'evidence' }); expect(context.items.get('letter')?.opened).toBeUndefined();
        expect(context.history.getAll()).toEqual(payload().history); expect(context.state.system.history).toEqual(payload().history); expect(receipt.diagnostics.join(' ')).toContain('missing');
    });

    it('detects in-place changes to a definition used to synthesize legacy inventory', async () => {
        const context = await fixture(), previous = SchemaRegistry.get('dialogue')!; let mutate: (() => void) | undefined;
        SchemaRegistry.register('dialogue', previous.refine(() => { const callback = mutate; mutate = undefined; callback?.(); return true; }));
        try {
            const legacy = { history: [], state: {}, system: { items: ['letter'] }, version: 1 };
            const plan = await prepareNarrativeSaveRestore(context.scope, 'B', 0, context.continuation, legacy);
            mutate = () => { (context.items as unknown as { definitions: Map<string, { name: string }> }).definitions.get('letter')!.name = 'Changed in-place'; };
            expect(() => commitJointModelRestore(context.scenes, context.flow, plan)).toThrow(/ownership/); expect(context.scenes.currentSceneName).toBe('A');
        } finally { SchemaRegistry.register('dialogue', previous); }
    });

    it('supports a primary state larger than the hot checkpoint budget without widening checkpoint defaults', async () => {
        const context = await fixture(); const large = payload(); large.state = { large: '雪'.repeat(400_000) } as unknown as typeof large.state;
        expect(() => snapshotNarrativePayload(large)).toThrow(/byte budget/);
        const plan = await prepareNarrativeSaveRestore(context.scope, 'B', 0, context.continuation, large); commitJointModelRestore(context.scenes, context.flow, plan);
        expect(context.state.get<string>('large')?.length).toBe(400_000);
    });

    it('bypasses dynamic item Map.has, public commits and overridable subtype hooks', async () => {
        const context = await fixture(); const forbidden = vi.fn(() => { throw new Error('Untrusted callback'); });
        (context.items as unknown as { definitions: Map<string, unknown> }).definitions.has = forbidden;
        Object.defineProperty(context.items, 'isValidStateItem', { configurable: true, value: forbidden });
        vi.spyOn(context.items, 'commitStateRestore').mockImplementation(forbidden);
        const plan = await prepareNarrativeSaveRestore(context.scope, 'B', 0, context.continuation, payload()); commitJointModelRestore(context.scenes, context.flow, plan);
        expect(forbidden).not.toHaveBeenCalled(); expect(context.items.get('letter')?.name).toBe('Saved letter');
    });

    it('severs caller payload aliases and rejects unknown full-inventory membership before preload', async () => {
        const context = await fixture(); const input = payload(); const plan = await prepareNarrativeSaveRestore(context.scope, 'B', 0, context.continuation, input);
        input.items[0].name = 'caller changed'; input.state.restored = false; commitJointModelRestore(context.scenes, context.flow, plan);
        expect(context.items.get('letter')?.name).toBe('Saved letter'); expect(context.state.state).toEqual({ restored: true });
        const second = await fixture(); const malformed = payload(); malformed.items[0].id = 'unknown'; const preload = vi.spyOn(second.scenes, 'prepareSaveRestore');
        await expect(prepareNarrativeSaveRestore(second.scope, 'B', 0, second.continuation, malformed)).rejects.toThrow(/definition/); expect(preload).not.toHaveBeenCalled();
    });

    it('refuses custom subclasses and unregistered Engine owners conservatively', async () => {
        const context = await fixture(); class CustomState extends StateManager {} class CustomHistory extends HistoryManager {} class CustomEvidence extends EvidenceManager {}
        for (const scope of [{ ...context.scope, state: new CustomState(context.events) }, { ...context.scope, history: new CustomHistory() }, { ...context.scope, items: new CustomEvidence() }]) {
            await expect(prepareNarrativeSaveRestore(scope, 'B', 0, context.continuation, payload())).rejects.toThrow(/do not support/);
        }
        await expect(prepareNarrativeSaveRestore(context.scope, 'B', 0, context.continuation, payload(), {})).rejects.toThrow(/Engine/);
        expect(context.scenes.currentSceneName).toBe('A');
    });

    it('checks registered Engine root ownership last after fresh schemas', async () => {
        const context = await fixture(), previous = SchemaRegistry.get('dialogue')!; let mutate: (() => void) | undefined;
        const engine = { destroyed: false, flow: context.flow, history: context.history, items: context.items, manifest: { nested: { current: true } }, resolver: () => 'old', scenes: context.scenes, stateManager: context.state };
        registerEngineRestoreOwner(engine, Object.keys(engine));
        SchemaRegistry.register('dialogue', previous.refine(() => { const callback = mutate; mutate = undefined; callback?.(); return true; }));
        try {
            const plan = await prepareNarrativeSaveRestore(context.scope, 'B', 0, context.continuation, payload(), engine);
            mutate = () => { engine.resolver = () => 'new'; };
            expect(() => commitJointModelRestore(context.scenes, context.flow, plan)).toThrow(/Engine restore ownership/);
            expect(context.scenes.currentSceneName).toBe('A'); expect(context.state.state).toEqual({ current: true });
        } finally { SchemaRegistry.register('dialogue', previous); }
    });

    it('allows persistent-only changes during validation while preserving narrative rollback boundaries', async () => {
        const context = await fixture(), previous = SchemaRegistry.get('dialogue')!; let mutate: (() => void) | undefined;
        SchemaRegistry.register('dialogue', previous.refine(() => { const callback = mutate; mutate = undefined; callback?.(); return true; }));
        try {
            const plan = await prepareNarrativeSaveRestore(context.scope, 'B', 0, context.continuation, payload()); mutate = () => context.state.setPersistent('readDuringValidation', true);
            commitJointModelRestore(context.scenes, context.flow, plan); expect(context.state.persistentState).toEqual({ global: true, readDuringValidation: true });
        } finally { SchemaRegistry.register('dialogue', previous); }
    });

    it('rejects inherited or accessor inventory control fields without invoking getters', async () => {
        const context = await fixture(); const getter = vi.fn(); const inherited = Object.create(Object.defineProperty({}, 'items', { get: getter })) as object;
        Object.assign(inherited, { history: [], state: {}, system: { items: ['letter'] }, version: 1 });
        await expect(prepareNarrativeSaveRestore(context.scope, 'B', 0, context.continuation, inherited)).rejects.toThrow(/own property/);
        const accessor = Object.defineProperty({ history: [], state: {}, system: {}, version: 1 }, 'items', { enumerable: true, get: getter });
        await expect(prepareNarrativeSaveRestore(context.scope, 'B', 0, context.continuation, accessor)).rejects.toThrow(/data properties/); expect(getter).not.toHaveBeenCalled();
    });

    it('rejects a forged prepared audio capsule without inspecting its methods', async () => {
        const context = await fixture(); const getter = vi.fn(); const capsule = Object.defineProperty({}, 'isCurrent', { get: getter });
        await expect(prepareNarrativeSaveRestore(context.scope, 'B', 0, context.continuation, payload(), undefined, capsule)).rejects.toThrow(/audio/); expect(getter).not.toHaveBeenCalled();
    });

    it('refuses before every model when a native audio admission starts in a fresh schema callback', async () => {
        const context = await fixture(), previous = SchemaRegistry.get('dialogue')!; const assets = createAssetManagerMock(), audio = new AudioManager();
        const bgm = new BgmHandler(assets, audio, createLoggerMock(), context.state, context.events), sfx = new SfxHandler(assets, audio, createLoggerMock());
        await bgm.execute({ action: 'play', assetUrl: '/old.ogg', type: 'bgm' }); const codec = getBuiltinStoryAudioCheckpoint(audio, { bgm, sfx })!;
        const capsule = await codec.prepare(codec.capture(), { assets, owns: () => true, signal: new AbortController().signal });
        let mutate: (() => void) | undefined, pending: Promise<unknown> | undefined;
        SchemaRegistry.register('dialogue', previous.refine(() => { const callback = mutate; mutate = undefined; callback?.(); return true; }));
        try {
            const plan = await prepareNarrativeSaveRestore(context.scope, 'B', 0, context.continuation, payload(), undefined, capsule);
            mutate = () => { pending = audio.playSfx('/new.wav'); };
            expect(() => commitJointModelRestore(context.scenes, context.flow, plan)).toThrow(/ownership/); expect(context.scenes.currentSceneName).toBe('A');
            expect(context.state.state).toEqual({ current: true }); expect(context.items.get('letter')?.name).toBe('Letter'); expect(context.history.getAll()[0].text).toBe('Old row'); await pending;
        } finally { SchemaRegistry.register('dialogue', previous); capsule.dispose(); audio.destroy(); }
    });

    it('rejects structural participant-group forgeries and freezes registered callback tables', async () => {
        const context = await fixture(); const callback = vi.fn();
        expect(() => prepareNarrativeParticipants({ guards: [], managers: context.scope, state: { adopt: callback } } as never, snapshotNarrativePayload(payload()), [])).toThrow(/foreign/);
        const group = captureNarrativeParticipants(context.scope); expect(Object.isFrozen(group)).toBe(true); expect(Object.isFrozen(group.guards)).toBe(true);
        expect(() => Object.defineProperty(group.state, 'adopt', { value: callback })).toThrow(); expect(() => Object.defineProperty(group.guards[0], 'current', { value: callback })).toThrow(); expect(callback).not.toHaveBeenCalled();
    });

    it('retires asynchronous preparation after an in-place narrative-state change', async () => {
        let count = 0, reached!: () => void, release!: () => void; const entered = new Promise<void>(resolve => { reached = resolve; });
        const context = await fixture(async () => { if (++count > 1) { reached(); await new Promise<void>(resolve => { release = resolve; }); } });
        const preparing = prepareNarrativeSaveRestore(context.scope, 'B', 0, context.continuation, payload()); await entered;
        context.state.set('changedDuringPreload', true); release(); await expect(preparing).rejects.toThrow(/owner changed/);
        expect(context.scenes.currentSceneName).toBe('A'); expect(context.items.get('letter')?.name).toBe('Letter'); expect(context.history.getAll()[0].text).toBe('Old row');
    });

    it('never invokes a model accessor introduced during validation', async () => {
        const context = await fixture(), previous = SchemaRegistry.get('dialogue')!; let mutate: (() => void) | undefined; const getter = vi.fn();
        SchemaRegistry.register('dialogue', previous.refine(() => { const callback = mutate; mutate = undefined; callback?.(); return true; }));
        const descriptor = Object.getOwnPropertyDescriptor(context.state, '_state')!;
        try {
            const plan = await prepareNarrativeSaveRestore(context.scope, 'B', 0, context.continuation, payload());
            mutate = () => Object.defineProperty(context.state, '_state', { configurable: true, get: getter });
            expect(() => commitJointModelRestore(context.scenes, context.flow, plan)).toThrow(/ownership/); expect(getter).not.toHaveBeenCalled(); expect(context.scenes.currentSceneName).toBe('A');
        } finally { Object.defineProperty(context.state, '_state', descriptor); SchemaRegistry.register('dialogue', previous); }
    });

    it.each(['bytes', 'nodes'] as const)('retains the explicit larger primary %s refusal before preload', async kind => {
        const context = await fixture(); const input = { ...payload(), state: kind === 'bytes' ? { huge: 'x'.repeat(32 * 1024 * 1024) } : { dense: Array.from({ length: 500_001 }, () => true) } };
        const preload = vi.spyOn(context.scenes, 'prepareSaveRestore'); await expect(prepareNarrativeSaveRestore(context.scope, 'B', 0, context.continuation, input)).rejects.toThrow(/budget|limits/);
        expect(preload).not.toHaveBeenCalled(); expect(context.scenes.currentSceneName).toBe('A'); expect(context.state.state).toEqual({ current: true });
    });

    it('preserves configured primary history capacity without widening checkpoint defaults', async () => {
        const context = await fixture(), history = new HistoryManager(300); const scope = { ...context.scope, history };
        const input = { ...payload(), history: Array.from({ length: 250 }, (_, timestamp) => ({ speaker: 'Saved', text: String(timestamp), timestamp })) };
        expect(() => snapshotNarrativePayload(input)).toThrow(/shape/); const plan = await prepareNarrativeSaveRestore(scope, 'B', 0, context.continuation, input);
        commitJointModelRestore(context.scenes, context.flow, plan); expect(history.length).toBe(250); expect(context.state.system.history).toHaveLength(250);
    });

    it('excludes foreign joint pairs, stale generations and repeated narrative adoption', async () => {
        const context = await fixture(), other = await fixture(); const plan = await prepareNarrativeSaveRestore(context.scope, 'B', 0, context.continuation, payload());
        expect(() => commitJointModelRestore(other.scenes, other.flow, plan)).toThrow(/foreign/); expect(other.state.state).toEqual({ current: true });
        commitJointModelRestore(context.scenes, context.flow, plan); expect(() => commitJointModelRestore(context.scenes, context.flow, plan)).toThrow(/used/);
        const stale = await prepareNarrativeSaveRestore(other.scope, 'B', 0, other.continuation, payload()); other.flow.reset();
        expect(() => commitJointModelRestore(other.scenes, other.flow, stale)).toThrow(/changed/); expect(other.state.state).toEqual({ current: true });
    });

    it('never invokes inherited output setters while preparing and adopting narrative data', async () => {
        const context = await fixture(); const setter = vi.fn(); const before = Object.getOwnPropertyDescriptor(Object.prototype, 'history');
        Object.defineProperty(Object.prototype, 'history', { configurable: true, set: setter });
        try {
            const plan = await prepareNarrativeSaveRestore(context.scope, 'B', 0, context.continuation, payload()); commitJointModelRestore(context.scenes, context.flow, plan);
            expect(setter).not.toHaveBeenCalled(); expect(context.history.getAll()[0].text).toBe('Saved row');
        } finally { if (before) Object.defineProperty(Object.prototype, 'history', before); else Reflect.deleteProperty(Object.prototype, 'history'); }
    });

    it('binds a prepared audio capsule to the exact registered Engine audio manager', async () => {
        const context = await fixture(); const assets = createAssetManagerMock(), audio = new AudioManager(), otherAudio = new AudioManager();
        const bgm = new BgmHandler(assets, audio, createLoggerMock(), context.state, context.events), sfx = new SfxHandler(assets, audio, createLoggerMock());
        const codec = getBuiltinStoryAudioCheckpoint(audio, { bgm, sfx })!; const capsule = await codec.prepare(codec.capture(), { assets, owns: () => true, signal: new AbortController().signal });
        const engine = { audio: otherAudio, destroyed: false, flow: context.flow, history: context.history, items: context.items, manifest: {}, scenes: context.scenes, stateManager: context.state };
        registerEngineRestoreOwner(engine, Object.keys(engine));
        try { await expect(prepareNarrativeSaveRestore(context.scope, 'B', 0, context.continuation, payload(), engine, capsule)).rejects.toThrow(/audio/); expect(context.scenes.currentSceneName).toBe('A'); }
        finally { capsule.dispose(); audio.destroy(); otherAudio.destroy(); }
    });

    it('retires registered native presenter epochs after all validation and before model adoption', async () => {
        const context = await fixture(); let epoch = 0, finish!: () => void;
        const initial = epoch; const pending = new Promise<void>(resolve => { finish = resolve; }).then(() => { if (epoch === initial) context.state.set('stalePresenterWrite', true); });
        registerPresentationRestoreOwner(context.flow.getHandler('dialogue')!, { capture: () => { const captured = epoch; return { current: () => captured === epoch, retire: () => { epoch++; } }; } });
        const engine = { destroyed: false, flow: context.flow, history: context.history, items: context.items, manifest: {}, scenes: context.scenes, stateManager: context.state };
        registerEngineRestoreOwner(engine, Object.keys(engine)); const owner = captureEngineRestoreOwner(engine);
        const plan = await prepareNarrativeSaveRestore(context.scope, 'B', 0, context.continuation, payload(), engine);
        expect(epoch).toBe(0); commitJointModelRestore(context.scenes, context.flow, plan); expect(epoch).toBe(1);
        expect(isEngineRestoreOwnerCurrent(owner)).toBe(false); expect(isEngineRestoreRootCurrent(owner)).toBe(true);
        finish(); await pending; expect(context.state.state).toEqual({ restored: true });
    });

    it('does not read inherited legacy history base fields', async () => {
        const context = await fixture(); const getter = vi.fn(); const before = Object.getOwnPropertyDescriptor(Object.prototype, 'speaker');
        Object.defineProperty(Object.prototype, 'speaker', { configurable: true, get: getter });
        try {
            const legacy = { history: [{}], state: {}, system: { items: [] }, version: 1 };
            const plan = await prepareNarrativeSaveRestore(context.scope, 'B', 0, context.continuation, legacy); commitJointModelRestore(context.scenes, context.flow, plan);
            expect(getter).not.toHaveBeenCalled(); expect(context.history.length).toBe(0);
        } finally { if (before) Object.defineProperty(Object.prototype, 'speaker', before); else Reflect.deleteProperty(Object.prototype, 'speaker'); }
    });

});
