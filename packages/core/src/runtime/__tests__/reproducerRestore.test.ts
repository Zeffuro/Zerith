import { Texture } from 'pixi.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { EngineDeps } from '../../Engine';
import type { IStorageProvider } from '../../interfaces/providers/index';
import type { BaseCommand } from '../../types/index';

import { Engine } from '../../Engine';
import { BgmHandler } from '../../handlers/BgmHandler';
import { CallHandler } from '../../handlers/CallHandler';
import { ChoiceHandler } from '../../handlers/ChoiceHandler';
import { DialogueHandler } from '../../handlers/DialogueHandler';
import { SfxHandler } from '../../handlers/SfxHandler';
import { WhileHandler } from '../../handlers/WhileHandler';
import { AnimationManager } from '../../managers/AnimationManager';
import { AudioManager } from '../../managers/AudioManager';
import { EventBus } from '../../managers/EventBus';
import { EvidenceManager } from '../../managers/EvidenceManager';
import { sourceFingerprint } from '../../managers/flowContinuation';
import { FlowManager } from '../../managers/FlowManager';
import { HistoryManager } from '../../managers/HistoryManager';
import { ReadProgressManager } from '../../managers/ReadProgressManager';
import { captureNativeReproducerSave, capturePreviewHandoffSave, SaveManager } from '../../managers/SaveManager';
import { SceneManager } from '../../managers/SceneManager';
import { StateManager } from '../../managers/StateManager';
import { registerBuiltinCheckpointHandlers } from '../../runtime/builtinCheckpointSupport';
import { captureNativeExecutionRunIdentity } from '../../runtime/executionRun';
import { captureNativeShownChoice } from '../../runtime/nativeShownChoice';
import { SchemaRegistry } from '../../schemas/index';
import { createAssetManagerMock, createDisplayManagerMock, createLoggerMock } from '../../test-utils/audioHarness';

vi.mock('@pixi/sound', async () => {
    const { createPixiSoundMock } = await import('../../test-utils/pixiSoundMock');
    return { sound: createPixiSoundMock() };
});

const cleanups: (() => void)[] = [];
const line = (text: string): BaseCommand => ({ instant: true, lineId: text, speaker: '', text, type: 'dialogue' });
const choice: BaseCommand = { options: [{ label: 'Left' }, { label: 'Right' }], type: 'choice' };
const flush = async () => { for (let index = 0; index < 100; index++) await Promise.resolve(); };

async function fixture(script = [line('Opening'), line('Second')], macros: Record<string, BaseCommand[]> = {}, legacy = false) {
    const assets = createAssetManagerMock(), display = createDisplayManagerMock(), events = new EventBus(), logger = createLoggerMock();
    const animations = new AnimationManager(), audio = new AudioManager(), history = new HistoryManager(), items = new EvidenceManager();
    const readProgress = new ReadProgressManager(), state = new StateManager(events);
    items.loadDefinitions({ letter: { description: 'Closed', name: 'Letter', type: 'evidence' } });
    items.add('letter');
    const scenes = new SceneManager({ assets, events, logger });
    if (legacy) scenes.loadScenes({ intro: script, next: [line('Next')] });
    else scenes.loadOwnedContent({ intro: script, next: [line('Next')] }, macros);
    await scenes.jumpToScene('intro');
    const flow = new FlowManager({ events, handlers: new Map(), logger, scenes });
    const bgm = new BgmHandler(assets, audio, logger, state, events), sfx = new SfxHandler(assets, audio, logger);
    const dialogue = new DialogueHandler(assets, animations, audio, display, events, flow, history, logger, state, {
        characters: { ada: { displayName: 'Ada Lovelace', name: 'Ada', nameColor: '#e46892' } }, readNamespace: () => 'intro', readProgress, typewriterSpeed: 0,
    });
    const choices = new ChoiceHandler(display, events, flow);
    const handlers = [bgm, sfx, dialogue, choices, new CallHandler(logger, scenes, flow), new WhileHandler(flow, logger, items, state)];
    registerBuiltinCheckpointHandlers(handlers);
    flow.registerHandlers(handlers);
    const slots = new Map<string, string>();
    const storage = { getItem: vi.fn((key: string) => slots.get(key)), removeItem: vi.fn((key: string) => { slots.delete(key); }),
        setItem: vi.fn((key: string, value: string) => { slots.set(key, value); }) } satisfies IStorageProvider;
    const thumbnail = vi.fn<() => string | undefined>(() => {});
    const getVersion = vi.fn<() => 1 | 2>(() => 2);
    const saves = new SaveManager({ captureThumbnailDataUrl: thumbnail, getContentSchemaVersion: getVersion, getCurrentSceneName: () => scenes.currentSceneName,
        getLastSavePoint: () => flow.lastSavePoint, getStateSnapshot: () => state.state, getSystemSnapshot: () => state.system,
        logInfo: message => logger.info(message), logWarn: message => logger.warn(message), serializeItems: () => items.serialize() }, storage);
    const engine = new Engine({}, { animations, assets, audio, display, events, flow, history, input: {}, items, notifications: {},
        overlay: {}, readProgress, saves, scenes, spritesheets: {}, startScreen: {}, state } as unknown as EngineDeps);
    cleanups.push(() => { engine.checkpoints.destroy(); flow.stop(); flow.destroyHandlers(); animations.destroy(); audio.destroy(); });
    return { assets, audio, bgm, choices, dialogue, engine, events, flow, getVersion, history, items, logger, readProgress, saves, scenes, slots, state, storage, thumbnail };
}

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe('native reproducer primary capture', () => {
    it('captures detached v3 narrative from the established dialogue without any save or checkpoint writes', async () => {
        const h = await fixture();
        h.state.set('route', { current: 'A' });
        h.state.setPersistent('SECRET', 'persisted');
        h.audio.setVolume('bgm', 0.21);
        h.engine.start(); await flush();
        await h.bgm.execute({ action: 'play', assetUrl: 'story.wav', loop: false, type: 'bgm', volume: 0.35 });
        await h.bgm.execute({ action: 'pause', type: 'bgm' });
        const checkpoint = h.engine.checkpoints.list();
        expect(h.history.getAll()[0].readState).toBeDefined();
        const save = captureNativeReproducerSave(h.engine, () => true);
        expect(save).toMatchObject({
            contentSchemaVersion: 2, continuation: { nextIndex: 1, provenance: { replay: { origin: { address: { path: [0], unit: { kind: 'scene', name: 'intro' } }, kind: 'authored' } } },
                replay: { command: line('Opening'), kind: 'dialogue' } }, narrative: { audio: { bgm: { gain: 0.35, paused: true }, sfx: [] }, items: [{ id: 'letter' }], version: 1 }, saveSchemaVersion: 3,
            sceneName: 'intro',
            state: { route: { current: 'A' } },
            system: { bgm: 'story.wav', dialogue: { text: 'Opening' }, history: [{ text: 'Opening' }], items: ['letter'] },
        });
        expect(save.system.history?.[0]).not.toHaveProperty('readState');
        expect(save).not.toHaveProperty('rollback');
        expect(save.meta).not.toHaveProperty('thumbnailDataUrl');
        expect(JSON.stringify(save)).not.toContain('SECRET');
        expect(JSON.stringify(save)).not.toContain('0.21');
        expect(h.storage.getItem).not.toHaveBeenCalled();
        expect(h.storage.setItem).not.toHaveBeenCalled();
        expect(h.storage.removeItem).not.toHaveBeenCalled();
        expect(h.thumbnail).not.toHaveBeenCalled();
        expect(h.engine.checkpoints.list()).toEqual(checkpoint);
        h.state.set('route', { current: 'B' });
        h.items.update('letter', { opened: true });
        h.history.clear();
        expect(save.state.route).toEqual({ current: 'A' });
        expect(save.narrative?.items[0]).not.toHaveProperty('opened');
        expect(save.system.history).toHaveLength(1);
    });

    it('captures a genuine shown macro choice, including quiet replay after native save load', async () => {
        vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => { run(0); return 1; });
        const h = await fixture([{ name: 'M', type: 'call' }, line('Tail')], { M: [choice] });
        h.engine.start(); await flush();
        expect(captureNativeShownChoice(h.flow)?.options.map(option => option.label)).toEqual(['Left', 'Right']);
        const release = h.flow.acquireSuspension();
        let save: ReturnType<typeof captureNativeReproducerSave>;
        try { save = captureNativeReproducerSave(h.engine, () => true); }
        finally { release(); }
        expect(save.continuation?.provenance?.replay).toMatchObject({
            frames: [{ callsite: { path: [0], unit: { kind: 'scene', name: 'intro' } }, macro: 'M' }],
            origin: { address: { path: [0], unit: { kind: 'macro', name: 'M' } }, kind: 'authored' },
        });
        await h.engine.applySaveState(save); await flush();
        expect(h.flow.isRestoringPresentation).toBe(true);
        expect(captureNativeShownChoice(h.flow)).toBeDefined();
        const replay = captureNativeReproducerSave(h.engine, () => true);
        expect(replay.continuation?.replay).toEqual(save.continuation?.replay);
        expect(replay.continuation?.provenance?.replay).toEqual(h.flow.currentPresentationContext?.provenance);
        expect(replay.continuation?.provenance?.replay?.origin).toEqual(save.continuation?.provenance?.replay?.origin);
        expect(replay.continuation?.provenance?.replay?.frames[0].callsite).toEqual(save.continuation?.provenance?.replay?.frames[0].callsite);
        expect(h.storage.setItem).not.toHaveBeenCalled();
    });

    it('refuses fake shown events and same-context direct replacement', async () => {
        const h = await fixture([choice, line('Tail')]);
        h.engine.start(); await flush();
        const context = h.flow.currentPresentationContext;
        expect(captureNativeShownChoice(h.flow)).toBeDefined();
        void h.choices.execute({ options: [{ label: 'Foreign' }], type: 'choice' }, context);
        h.events.emit('choice:shown', 1);
        expect(h.flow.currentPresentationSettled).toBe(true);
        expect(() => captureNativeReproducerSave(h.engine, () => true)).toThrow(/shown choice/);
    });

    it('refuses native legacy playback and pending entry or revealed-only dialogue', async () => {
        const legacy = await fixture(undefined, {}, true);
        legacy.engine.start(); await flush();
        expect(legacy.flow.currentPresentationSettled).toBe(true);
        expect(() => captureNativeReproducerSave(legacy.engine, () => true)).toThrow(/settled native/);
        const h = await fixture();
        const release = h.flow.acquireSuspension();
        h.engine.start(); await flush();
        expect(() => captureNativeReproducerSave(h.engine, () => true)).toThrow(/shown choice/);
        release(); await flush();
        await h.dialogue.execute(line('Foreign') as Parameters<DialogueHandler['execute']>[0], h.flow.currentPresentationContext);
        expect(() => captureNativeReproducerSave(h.engine, () => true)).toThrow(/shown choice/);
    });

    it('refuses an in-flight Engine save restore before adopting a pending replay', async () => {
        const h = await fixture();
        h.engine.start(); await flush();
        const save = captureNativeReproducerSave(h.engine, () => true);
        let finish!: () => void;
        vi.spyOn(h.assets, 'preloadSceneAssets').mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
        const load = h.engine.applySaveState(save); await flush();
        expect(h.flow.currentPresentationSettled).toBe(true);
        expect(() => captureNativeReproducerSave(h.engine, () => true)).toThrow(/settled native/);
        expect(finish).toBeTypeOf('function');
        finish(); await load; await flush();
        expect(captureNativeReproducerSave(h.engine, () => true).system.dialogue?.text).toBe('Opening');
    });

    it('refuses an in-flight SceneManager navigation', async () => {
        const h = await fixture();
        h.engine.start(); await flush();
        let finish!: () => void;
        vi.spyOn(h.assets, 'preloadSceneAssets').mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
        const navigation = h.scenes.jumpToScene('next'); await flush();
        expect(() => captureNativeReproducerSave(h.engine, () => true)).toThrow(/shown choice/);
        finish(); await navigation;
        expect(h.scenes.currentSceneName).toBe('next');
    });

    it('refuses pending replay on a stopped run and allows its later native presentation', async () => {
        const from = await fixture();
        from.engine.start(); await flush();
        const save = captureNativeReproducerSave(from.engine, () => true);
        const to = await fixture();
        await to.engine.applySaveState(save);
        expect(to.flow.currentPresentationContext).toBeUndefined();
        expect(() => captureNativeReproducerSave(to.engine, () => true)).toThrow(/shown choice/);
        to.engine.start(); await flush();
        expect(captureNativeReproducerSave(to.engine, () => true).continuation?.replay).toEqual(save.continuation?.replay);
    });

    it('refuses pending primary story audio until the native handler settles', async () => {
        const h = await fixture();
        h.engine.start(); await flush();
        let finish!: (url: string) => void;
        vi.spyOn(h.assets, 'resolve').mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
        const play = h.bgm.execute({ action: 'play', assetUrl: 'later.wav', type: 'bgm' }); await flush();
        expect(() => captureNativeReproducerSave(h.engine, () => true)).toThrow(/story audio/);
        finish('later.wav'); await play;
        expect(captureNativeReproducerSave(h.engine, () => true).narrative?.audio.bgm).toBeDefined();
    });

    it.each(['initial', 'state', 'navigation', 'save-manager', 'schema'])('refuses changed %s during callbacks', async kind => {
        const h = await fixture();
        h.engine.start(); await flush();
        let count = 0;
        const schema = SchemaRegistry.get('dialogue')!;
        const owns = () => {
            count++;
            if (kind === 'initial') h.state.set('route', 'replacement');
            if (kind === 'state' && count === 3) h.state.set('route', 'replacement');
            if (kind === 'navigation' && count === 2) h.scenes.currentIndex = 0;
            return true;
        };
        if (kind === 'save-manager') h.getVersion.mockImplementationOnce(() => { h.saves.destroy(); return 2; });
        if (kind === 'schema') h.getVersion.mockImplementationOnce(() => { SchemaRegistry.register('dialogue', schema); return 2; });
        try {
            expect(() => captureNativeReproducerSave(h.engine, owns)).toThrow(/ownership changed/);
            expect(h.storage.setItem).not.toHaveBeenCalled();
        } finally { if (kind === 'schema') SchemaRegistry.register('dialogue', schema); }
    });

    it('rejects accessor-bearing narrative data without executing accessors', async () => {
        const h = await fixture();
        h.engine.start(); await flush();
        const getter = vi.fn(() => Texture.WHITE);
        Object.defineProperty(h.state.system.dialogue!, 'portraitUrl', { enumerable: true, get: getter });
        expect(() => captureNativeReproducerSave(h.engine, () => true)).toThrow(/own data/);
        expect(getter).not.toHaveBeenCalled();
    });
});

async function handoffAtChoice() {
    const script = [line('Opening'), choice, line('Tail')];
    const h = await fixture(script);
    const checkpoints = h.engine.checkpoints;
    h.state.set('score', 3);
    h.engine.start(); await flush();
    h.state.set('score', 9);
    void h.engine.playNext(); await flush();
    h.events.emit('input:navigate', 'down');
    return { checkpoints, h, save: capturePreviewHandoffSave(h.engine, () => true), script };
}

async function parkedHandoffDestination(script: BaseCommand[]) {
    const h = await fixture(script);
    const executed = vi.fn();
    h.events.on('flow:execution', executed);
    await h.scenes.jumpToScene('intro', script.length);
    h.engine.start(); await flush();
    expect(executed).not.toHaveBeenCalled();
    expect(h.history.getAll()).toEqual([]);
    return { ...h, executed };
}

describe('owned Preview handoff', () => {
    it('quietly restores exact ordered frames and can capture them again at the retained choice', async () => {
        vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => { run(0); return 1; });
        const { checkpoints, h, save } = await handoffAtChoice();
        expect(save.renderedChoice).toEqual({ labels: ['Left', 'Right'], selected: 1 });
        expect(save.system.history?.[0].readState).toBeDefined();
        expect(save.rollback.frames.map(frame => frame.payload.state.score)).toEqual([3, 9]);
        expect(h.storage.getItem).not.toHaveBeenCalled();
        expect(h.storage.setItem).not.toHaveBeenCalled();
        expect(h.storage.removeItem).not.toHaveBeenCalled();
        expect(h.thumbnail).not.toHaveBeenCalled();
        const script = [line('Opening'), choice, line('Revised')];
        const continuation = save.continuation!;
        continuation.runtimeScript[2].command = script[2];
        continuation.sourceFingerprint = sourceFingerprint(script, []);
        save.rollback.sources[0].sourceFingerprint = continuation.sourceFingerprint;
        save.rollback.sources[0].runtimeScript[2].command = script[2];

        const to = await parkedHandoffDestination(script);
        const reads = to.readProgress.getAll();
        const selected = vi.fn();
        to.events.on('choice:selected', selected);
        await expect(to.engine.restoreReproducerSave(save, { owns: () => true })).rejects.toThrow();
        await to.engine.restorePreviewHandoffSave(save, { owns: () => true });
        expect(to.state.get('score')).toBe(9);
        expect(to.history.serialize()).toEqual(h.history.serialize());
        expect(to.readProgress.getAll()).toEqual(reads);
        expect(selected).not.toHaveBeenCalled();
        expect(to.executed).toHaveBeenCalledTimes(1);
        expect(to.engine.checkpoints.list().map(entry => entry.metadata)).toEqual(checkpoints.list().map(entry => entry.metadata));
        const recaptured = capturePreviewHandoffSave(to.engine, () => true);
        expect(recaptured.renderedChoice).toEqual(save.renderedChoice);
        const [earlier, anchor] = recaptured.rollback.frames;
        expect(earlier).toEqual(save.rollback.frames[0]);
        const previous = save.rollback.frames[1];
        expect(anchor).toEqual({ ...previous, continuation: { ...previous.continuation, provenance: {
            ...previous.continuation.provenance, occurrence: to.flow.currentPresentationContext?.occurrence,
        } } });
        const second = await parkedHandoffDestination(script);
        await second.engine.restorePreviewHandoffSave(recaptured, { owns: () => true });
        expect(second.engine.checkpoints.list()).toHaveLength(2);
        second.events.emit('input:confirm'); await flush();
        expect(second.state.system.dialogue?.text).toBe('Revised');
        await second.engine.restoreCheckpoint(second.engine.checkpoints.list()[0].handle); await flush();
        expect(second.state.get('score')).toBe(3);
        expect(second.state.system.dialogue?.text).toBe('Opening');
    });

    it('rejects forged earlier replay before adopting primary state or publishing history', async () => {
        const { save, script } = await handoffAtChoice();
        const to = await parkedHandoffDestination(script);
        save.rollback.frames[0].continuation.replay!.command.text = 'Forged';
        const loaded = vi.fn();
        to.events.on('state:loaded', loaded);
        await expect(to.engine.restorePreviewHandoffSave(save, { owns: () => true })).rejects.toThrow(/rollback history/);
        expect(to.state.get('score')).toBeUndefined();
        expect(to.engine.checkpoints.list()).toEqual([]);
        expect(to.executed).not.toHaveBeenCalled();
        expect(loaded).not.toHaveBeenCalled();
    });

    it.each(['abort', 'owner'] as const)('rejects a stale handoff during the asynchronous preflight (%s)', async kind => {
        const { save, script } = await handoffAtChoice();
        const to = await parkedHandoffDestination(script);
        const signal = new AbortController();
        let finish!: () => void, owns = true;
        vi.spyOn(to.assets, 'preloadSceneAssets').mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
        const pending = to.engine.restorePreviewHandoffSave(save, { owns: () => owns, signal: signal.signal });
        const rejected = expect(pending).rejects.toThrow();
        await flush();
        expect(finish).toBeTypeOf('function');
        if (kind === 'abort') signal.abort();
        else owns = false;
        finish(); await rejected;
        expect(to.state.get('score')).toBeUndefined();
        expect(to.engine.checkpoints.list()).toEqual([]);
        expect(to.executed).not.toHaveBeenCalled();
    });
});

describe('native reproducer restore', () => {
    it('preserves the displayed line when its interpolated variable changed after rendering', async () => {
        const h = await fixture([{ ...line('Score {score}'), speaker: 'ada' }, line('Next')]);
        h.state.set('score', 3);
        h.engine.start(); await flush();
        expect(h.state.system.dialogue?.text).toBe('Score 3');
        h.state.set('score', 9);
        const save = captureNativeReproducerSave(h.engine, () => true);
        await h.engine.playNext(); await flush();
        await h.engine.restoreReproducerSave(save, { owns: () => true });
        expect(h.state.system.dialogue?.text).toBe('Score 3');
        expect(h.state.get('score')).toBe(9);
        const renderer = (h.dialogue as unknown as { renderer: { nameText: { style: { fill: unknown }; text: string } } }).renderer;
        expect(renderer.nameText.text).toBe('Ada Lovelace');
        expect(renderer.nameText.style.fill).toBe('#e46892');
        expect(h.flow.currentPresentationSettled).toBe(true);
    });

    it('quietly restores an exact nested choice and captured narrative without importing globals or preferences', async () => {
        vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => { run(0); return 1; });
        const h = await fixture([line('Opening'), { name: 'M', type: 'call' }, line('Tail')], { M: [choice] });
        h.state.set('score', 9);
        h.engine.start(); await flush();
        void h.engine.playNext(); await flush();
        const original = captureNativeShownChoice(h.flow);
        const save = captureNativeReproducerSave(h.engine, () => true);
        h.events.emit('input:choose', 0); await flush();
        expect(h.state.system.dialogue?.text).toBe('Tail');
        h.state.setPersistent('route', 'new preference');
        h.audio.setVolume('bgm', 0.42);
        h.state.set('score', 17);
        const reads = h.readProgress.getAll();
        await h.engine.restoreReproducerSave(save, { owns: () => true }); await flush();
        expect(captureNativeShownChoice(h.flow)).toBeDefined();
        expect(captureNativeShownChoice(h.flow)).not.toBe(original);
        expect(h.flow.currentPresentationContext?.provenance.origin).toMatchObject({ address: { path: [0], unit: { kind: 'macro', name: 'M' } } });
        expect(h.state.get('score')).toBe(9);
        expect(h.state.getPersistent('route')).toBe('new preference');
        expect(h.audio.getVolumes().bgmVolume).toBe(0.42);
        expect(h.history.getAll().map(entry => entry.text)).toEqual(['Opening']);
        expect(h.readProgress.getAll()).toEqual(reads);
        expect(h.storage.setItem).not.toHaveBeenCalled();
    });

    it.each(['asset', 'origin', 'source'] as const)('refuses bad %s before any resource preload or mutation', async cause => {
        const h = await fixture();
        h.engine.start(); await flush();
        const save = captureNativeReproducerSave(h.engine, () => true);
        const continuation = save.continuation!;
        if (cause === 'asset') save.system.background = '/assets/%2e%2e/outside.png';
        if (cause === 'origin') continuation.replay!.command.text = 'Injected';
        if (cause === 'source') h.scenes.addScene('intro', [line('Replacement')]);
        const before = h.flow.currentPresentationContext;
        const preload = vi.spyOn(h.assets, 'preloadSceneAssets').mockClear();
        const notify = vi.fn(); h.events.on('state:loaded', notify);
        await expect(h.engine.restoreReproducerSave(save, { owns: () => true })).rejects.toThrow();
        expect(preload).not.toHaveBeenCalled();
        expect(notify).not.toHaveBeenCalled();
        expect(h.flow.currentPresentationContext).toBe(before);
        expect(h.state.system.dialogue?.text).toBe('Opening');
    });

    it.each(['abort', 'variables', 'new run'] as const)('keeps the newer baseline when %s changes during authored asset preparation', async cause => {
        const h = await fixture();
        h.state.set('score', 2); h.engine.start(); await flush();
        const save = captureNativeReproducerSave(h.engine, () => true);
        h.state.set('score', 5);
        let ready!: () => void;
        const preload = vi.spyOn(h.assets, 'preloadSceneAssets').mockClear().mockImplementationOnce(() => new Promise(resolve => { ready = resolve; }));
        const abort = new AbortController(), notified = vi.fn();
        h.events.on('state:loaded', notified);
        const restore = expect(h.engine.restoreReproducerSave(save, { owns: () => true, signal: abort.signal })).rejects.toThrow();
        await flush();
        expect(preload).toHaveBeenCalledOnce();
        if (cause === 'abort') abort.abort();
        if (cause === 'variables') h.state.set('score', 12);
        if (cause === 'new run') h.engine.start();
        const active = captureNativeExecutionRunIdentity(h.flow);
        ready(); await restore; await flush();
        expect(active?.()).toBe(true);
        expect(h.state.get('score')).toBe(cause === 'variables' ? 12 : 5);
        expect(notified).not.toHaveBeenCalled();
        await h.engine.playNext(); await flush();
        expect(h.state.system.dialogue?.text).toBe('Second');
    });

    it('rechecks the caller after synchronous final continuation schema callbacks', async () => {
        const schema = SchemaRegistry.get('dialogue')!;
        let owns = true, prepared = false;
        SchemaRegistry.register('dialogue', schema.refine(() => { if (prepared) owns = false; return true; }));
        try {
            const h = await fixture();
            h.state.set('score', 2); h.engine.start(); await flush();
            const save = captureNativeReproducerSave(h.engine, () => true);
            h.state.set('score', 5);
            vi.spyOn(h.assets, 'preloadSceneAssets').mockImplementationOnce(() => { prepared = true; return Promise.resolve(); });
            await expect(h.engine.restoreReproducerSave(save, { owns: () => owns })).rejects.toThrow(/final validation/u);
            expect(h.state.get('score')).toBe(5);
            expect(h.state.system.dialogue?.text).toBe('Opening');
        } finally { SchemaRegistry.register('dialogue', schema); }
    });

    it('reports applied narrative if a notification starts a newer run before quiet replay', async () => {
        const h = await fixture([line('Score {score}'), line('Next')]);
        h.state.set('score', 1); h.engine.start(); await flush();
        h.state.set('score', 2);
        const save = captureNativeReproducerSave(h.engine, () => true);
        h.state.set('score', 5);
        let newer: (() => boolean) | undefined;
        h.events.once('state:loaded', () => { h.engine.start(); newer = captureNativeExecutionRunIdentity(h.flow); });
        await expect(h.engine.restoreReproducerSave(save, { owns: () => true })).rejects.toThrow(/Preview changed before replay/u);
        await flush();
        expect(newer?.()).toBe(true);
        expect(h.state.get('score')).toBe(2);
        expect(h.state.system.dialogue?.text).toBe('Score 2');
    });

    it('does not acknowledge the next occurrence when the saved choice is consumed synchronously', async () => {
        vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => { run(0); return 1; });
        const h = await fixture([{ body: [choice], key: 'loop', maxIterations: 2, type: 'while', value: true }]);
        h.state.set('loop', true); h.engine.start(); await flush();
        const save = captureNativeReproducerSave(h.engine, () => true);
        expect(h.flow.currentPresentationContext?.provenance.iterations[0].index).toBe(0);
        h.events.once('choice:shown', () => h.events.emit('input:confirm'));
        await expect(h.engine.restoreReproducerSave(save, { owns: () => true })).rejects.toThrow(/different presentation/u);
        expect(h.flow.isStarted).toBe(false);
    });

    it('refuses an already suspended preview before preloading or adopting any model', async () => {
        const h = await fixture(); h.engine.start(); await flush();
        const save = captureNativeReproducerSave(h.engine, () => true);
        const preload = vi.spyOn(h.assets, 'preloadSceneAssets').mockClear();
        const release = h.flow.acquireSuspension();
        try {
            await expect(h.engine.restoreReproducerSave(save, { owns: () => true })).rejects.toThrow(/current preview suspension/u);
            expect(preload).not.toHaveBeenCalled();
        } finally { release(); }
    });

    it('does not acknowledge a replay stopped at native dispatch before presentation', async () => {
        const h = await fixture(); h.engine.start(); await flush();
        const save = captureNativeReproducerSave(h.engine, () => true);
        h.events.once('flow:execution', () => h.engine.stop());
        await expect(h.engine.restoreReproducerSave(save, { owns: () => true })).rejects.toThrow(/saved presentation/u);
        expect(h.engine.isStarted).toBe(false);
        expect(h.flow.currentPresentationContext).toBeUndefined();
    });
});
