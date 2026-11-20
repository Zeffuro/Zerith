import { afterEach, expect, it, vi } from 'vitest';

vi.mock('@pixi/sound', async () => {
    const { createPixiSoundMock } = await import('../../test-utils/pixiSoundMock');
    return { sound: createPixiSoundMock() };
});

import { sound } from '@pixi/sound';
import { DOMAdapter } from 'pixi.js';

import type { createPixiSoundMock } from '../../test-utils/pixiSoundMock';
import type { BaseCommand } from '../../types';
import type { CheckpointRestoreWitness } from '../NarrativeCheckpointController';

import { Engine, type EngineDeps } from '../../Engine';
import { BgmHandler } from '../../handlers/BgmHandler';
import { DialogueHandler } from '../../handlers/DialogueHandler';
import { SfxHandler } from '../../handlers/SfxHandler';
import { AnimationManager } from '../../managers/AnimationManager';
import { AudioManager } from '../../managers/AudioManager';
import { EventBus } from '../../managers/EventBus';
import { EvidenceManager } from '../../managers/EvidenceManager';
import { FlowManager } from '../../managers/FlowManager';
import { HistoryManager } from '../../managers/HistoryManager';
import { ReadProgressManager } from '../../managers/ReadProgressManager';
import { SaveManager } from '../../managers/SaveManager';
import { SceneManager } from '../../managers/SceneManager';
import { StateManager } from '../../managers/StateManager';
import { createAssetManagerMock, createDisplayManagerMock, createLoggerMock } from '../../test-utils/audioHarness';
import { registerBuiltinCheckpointHandlers } from '../builtinCheckpointSupport';
import { captureNativeExecutionRunIdentity } from '../executionRun';

const audioUrl = 'checkpoint-reentry.wav';
const library = sound as unknown as ReturnType<typeof createPixiSoundMock>;
const closers: (() => void)[] = [];
const line = (text: string): BaseCommand => ({ instant: true, lineId: text, speaker: '', text, type: 'dialogue' });

async function fixture() {
    const assets = createAssetManagerMock(), display = createDisplayManagerMock(), events = new EventBus(), logger = createLoggerMock();
    const animations = new AnimationManager(), audio = new AudioManager(), history = new HistoryManager(), items = new EvidenceManager();
    const readProgress = new ReadProgressManager(), state = new StateManager(events);
    const scenes = new SceneManager({ assets, events, logger });
    scenes.loadOwnedContent({ intro: [
        line('First'),
        { action: 'play', assetUrl: audioUrl, loop: true, type: 'bgm' },
        line('Second'),
        { action: 'stop', type: 'bgm' },
        line('Third'),
    ] });
    await scenes.jumpToScene('intro');
    const flow = new FlowManager({ events, handlers: new Map(), logger, scenes });
    const handlers = [
        new BgmHandler(assets, audio, logger, state, events),
        new DialogueHandler(assets, animations, audio, display, events, flow, history, logger, state, { readNamespace: () => 'intro', readProgress, typewriterSpeed: 0 }),
        new SfxHandler(assets, audio, logger),
    ];
    registerBuiltinCheckpointHandlers(handlers);
    flow.registerHandlers(handlers);
    const slots = new Map<string, string>();
    const saves = new SaveManager({
        getCurrentSceneName: () => scenes.currentSceneName,
        getFlowContinuation: () => flow.captureSaveContinuation(),
        getHistorySnapshot: () => history.serialize(),
        getLastSavePoint: () => flow.lastSavePoint,
        getStateSnapshot: () => state.state,
        getSystemSnapshot: () => state.system,
        logInfo: message => logger.info(message),
        logWarn: message => logger.warn(message),
        serializeItems: () => items.serialize(),
    }, {
        getItem: key => slots.get(key),
        removeItem: key => { slots.delete(key); },
        setItem: (key, value) => { slots.set(key, value); },
    });
    const engine = new Engine({}, { animations, assets, audio, display, events, flow, history, input: {}, items, notifications: {}, overlay: {},
        readProgress, saves, scenes, spritesheets: {}, startScreen: {}, state } as unknown as EngineDeps);
    const checkpoints = engine.checkpoints;
    closers.push(() => {
        checkpoints.destroy();
        engine.stop();
        flow.destroyHandlers();
        saves.destroy();
        animations.destroy();
        audio.destroy();
    });
    engine.setState('route', 'first');
    engine.start();
    await flush();
    engine.setState('route', 'second');
    await engine.playNext();
    await flush();
    saves.save(1);
    const savedSecond = await saves.load(1);
    engine.setState('route', 'third');
    await engine.playNext();
    await flush();
    saves.save(2);
    const savedThird = await saves.load(2);
    expect(savedSecond).toMatchObject({ narrative: { audio: { bgm: { source: { url: audioUrl } } } }, state: { route: 'second' } });
    expect(savedThird).toMatchObject({ narrative: { audio: { sfx: [], version: 1 } }, state: { route: 'third' }, system: { dialogue: { text: 'Third' } } });
    expect(savedThird?.narrative?.audio.bgm).toBeUndefined();
    if (!savedSecond || !savedThird) throw new Error('The native save fixtures were unavailable.');
    expect(checkpoints.list().map(entry => entry.metadata.text)).toEqual(['First', 'Second', 'Third']);
    const [quiet, audible, other] = checkpoints.list().map(entry => entry.handle);
    engine.setState('route', 'live');
    return { audible, audio, checkpoints, engine, events, flow, history, other, quiet, savedSecond, savedThird, scenes, state };
}

async function flush() {
    for (let index = 0; index < 100; index++) await Promise.resolve();
}

function observeRestore(operation: Promise<void>) {
    let outcome: PromiseSettledResult<void> | undefined;
    void operation.then(value => { outcome = { status: 'fulfilled', value }; }, (error: unknown) => { outcome = { reason: error, status: 'rejected' }; });
    return () => outcome;
}

afterEach(() => {
    for (const close of closers.splice(0)) close();
    library.useLegacy = true;
    vi.restoreAllMocks();
});

it.each([
    { first: 'checkpoint', middle: 'checkpoint' },
    { first: 'save', middle: 'checkpoint' },
    { first: 'checkpoint', middle: 'save' },
])('$first restore superseded by $middle restore leaves the abort callback as the sole winner', async ({ first, middle }) => {
    const h = await fixture();
    const loaded: { route: unknown; text: string | undefined }[] = [];
    h.events.on('state:loaded', save => { loaded.push({ route: save.state.route, text: save.system.dialogue?.text }); });
    const added = library.add.mock.calls.length, played = library.play.mock.calls.length;
    library.useLegacy = false;
    let reply!: (response: Response) => void;
    const delayed = new Promise<Response>(resolve => { reply = resolve; });
    const lateResponse = new Response(new Uint8Array([1, 2, 3]));
    const readLateResponse = vi.spyOn(lateResponse, 'arrayBuffer').mockResolvedValue(new ArrayBuffer(3));
    // Allow the original response to arrive even after the request is aborted.
    const fetch = vi.spyOn(DOMAdapter.get(), 'fetch').mockRejectedValue(new Error('Unexpected audio request')).mockReturnValueOnce(delayed);
    try {
        const initial = observeRestore(first === 'save' ? h.engine.applySaveState(h.savedSecond) : h.engine.restoreCheckpoint(h.audible));
        await flush();
        expect(fetch).toHaveBeenCalledOnce();
        expect(fetch.mock.calls[0][0]).toBe(audioUrl);
        expect(initial()).toBeUndefined();
        expect(h.state.get('route')).toBe('live');
        expect(h.state.system.dialogue?.text).toBe('Third');
        expect(loaded).toEqual([]);

        const signal = fetch.mock.calls[0][1]?.signal;
        if (!(signal instanceof AbortSignal)) throw new Error('Audio staging did not expose a fetch abort signal.');
        expect(signal.aborted).toBe(false);
        let newest: ReturnType<typeof observeRestore> | undefined;
        signal.addEventListener('abort', () => { newest = observeRestore(h.engine.restoreCheckpoint(h.quiet)); }, { once: true });
        const older = observeRestore(middle === 'save' ? h.engine.applySaveState(h.savedThird) : h.engine.restoreCheckpoint(h.other));
        expect(signal.aborted).toBe(true);
        expect(newest).toBeTypeOf('function');
        await flush();

        const superseded = [initial(), older()];
        for (const outcome of superseded) {
            expect(outcome?.status).toBe('rejected');
            if (outcome?.status === 'rejected') expect(outcome.reason).toBeInstanceOf(Error);
        }
        expect(newest?.()).toEqual({ status: 'fulfilled', value: undefined });
        const expectWinner = () => {
            expect(h.state.get('route')).toBe('first');
            expect(h.state.system.dialogue?.text).toBe('First');
            expect(h.history.getAll().map(entry => entry.text)).toEqual(['First']);
            const branch = h.checkpoints.list();
            expect(branch).toHaveLength(1);
            expect(branch[0].handle).toBe(h.quiet);
            expect(h.checkpoints.backTarget()).toBeUndefined();
            expect(loaded).toEqual([{ route: 'first', text: 'First' }]);
            expect(h.audio.currentBgmUrl).toBeUndefined();
            expect(h.flow.currentPresentationSettled).toBe(true);
        };
        expectWinner();

        reply(lateResponse);
        await flush();
        expect(readLateResponse).toHaveBeenCalledOnce();
        expectWinner();
        expect(fetch).toHaveBeenCalledOnce();
        expect(library.add).toHaveBeenCalledTimes(added);
        expect(library.play).toHaveBeenCalledTimes(played);

        library.useLegacy = true;
        await h.engine.playNext();
        await flush();
        expect(h.state.system.dialogue?.text).toBe('Second');
        const branch = h.checkpoints.list();
        expect(branch.map(entry => entry.metadata.text)).toEqual(['First', 'Second']);
        expect(branch[0].handle).toBe(h.quiet);
        expect(branch[1].handle).not.toBe(h.audible);
        expect(loaded).toEqual([{ route: 'first', text: 'First' }]);
    } finally {
        reply(lateResponse);
        await flush();
    }
});

it.each(['environment change', 'explicit clear'])('expires handles before abort callbacks during %s', async cause => {
    const h = await fixture(), manifest = h.engine.manifest;
    const loaded = vi.fn();
    h.events.on('state:loaded', loaded);
    library.useLegacy = false;
    let reply!: (response: Response) => void;
    const delayed = new Promise<Response>(resolve => { reply = resolve; });
    const fetch = vi.spyOn(DOMAdapter.get(), 'fetch').mockReturnValue(delayed);
    let nested: ReturnType<typeof observeRestore> | undefined;
    const pending = observeRestore(h.engine.restoreCheckpoint(h.audible));
    try {
        await flush();
        expect(fetch).toHaveBeenCalledOnce();
        const signal = fetch.mock.calls[0][1]?.signal;
        if (!(signal instanceof AbortSignal)) throw new Error('Audio staging did not expose a fetch abort signal.');
        signal.addEventListener('abort', () => {
            h.engine.setManifest(manifest);
            nested = observeRestore(h.engine.restoreCheckpoint(h.audible));
        }, { once: true });
        if (cause === 'environment change') {
            h.engine.setManifest({ title: 'Changed environment' });
            await expect(h.engine.restoreCheckpoint(h.other)).rejects.toThrow(/foreign|expired/u);
        } else h.checkpoints.clear();
        await flush();
        expect(fetch).toHaveBeenCalledOnce();
        expect(pending()?.status).toBe('rejected');
        expect(nested?.()?.status).toBe('rejected');
        expect(h.checkpoints.list()).toEqual([]);
        expect(h.state.get('route')).toBe('live');
        expect(loaded).not.toHaveBeenCalled();
    } finally {
        reply(new Response(new ArrayBuffer(3)));
        await flush();
    }
});

function deferCheckpointAudio() {
    library.useLegacy = false;
    const response = new Response(new ArrayBuffer(3));
    vi.spyOn(response, 'arrayBuffer').mockResolvedValue(new ArrayBuffer(3));
    let reply!: () => void;
    const pending = new Promise<Response>(resolve => { reply = () => { resolve(response); }; });
    const fetch = vi.spyOn(DOMAdapter.get(), 'fetch').mockRejectedValue(new Error('Unexpected audio request')).mockReturnValueOnce(pending);
    return { fetch, reply };
}

async function expectRetiredCheckpointWitness(restore: Promise<Readonly<{ isCurrent(): boolean }>>) {
    const [result] = await Promise.allSettled([restore]);
    if (result.status === 'fulfilled') expect(result.value.isCurrent()).toBe(false);
    else expect(result.reason).toBeInstanceOf(Error);
}

it('keeps a current checkpoint witness behind caller suspension until explicit playback', async () => {
    const h = await fixture(), release = h.flow.acquireSuspension();
    const originalRun = captureNativeExecutionRunIdentity(h.flow);
    const executions = vi.fn(), loaded = vi.fn();
    h.events.on('flow:execution', executions);
    h.events.on('state:loaded', loaded);
    try {
        const witness = await h.engine.restoreCheckpoint(h.quiet, { restart: false });
        await flush();
        expect(witness.isCurrent()).toBe(true);
        expect(originalRun?.()).toBe(true);
        expect(h.flow.isBusy).toBe(false);
        expect(h.flow.currentPresentationContext).toBeUndefined();
        expect(executions).not.toHaveBeenCalled();
        expect(loaded).toHaveBeenCalledOnce();
        expect(h.state.get('route')).toBe('first');
        expect(h.state.system.dialogue?.text).toBe('First');
        expect(h.checkpoints.list()).toHaveLength(1);
        expect(h.checkpoints.list()[0].handle).toBe(h.quiet);
        h.state.setPersistent('current preference', 'kept');
        h.audio.setVolume('voice', 0.4);
        expect(witness.isCurrent()).toBe(true);

        h.engine.start();
        expect(witness.isCurrent()).toBe(false);
        await flush();
        expect(executions).not.toHaveBeenCalled();
        release();
        await flush();
        expect(executions).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ commandType: 'dialogue' }));
        expect(h.flow.currentPresentationSettled).toBe(true);
        expect(h.history.getAll().map(entry => entry.text)).toEqual(['First']);
        expect(h.state.system.dialogue?.text).toBe('First');
        expect(loaded).toHaveBeenCalledOnce();
    } finally { release(); }
});

it.each(['same-scene navigation', 'Flow reset'])('retires the checkpoint witness after synchronous %s in state:loaded', async action => {
    const h = await fixture(), originalRun = captureNativeExecutionRunIdentity(h.flow);
    const executions = vi.fn();
    h.events.on('flow:execution', executions);
    let adoptedNavigation: object | undefined, cursor: number | undefined, navigation: Promise<void> | undefined;
    const mutate = vi.fn(() => {
        adoptedNavigation = h.scenes.getOwnedNavigation();
        cursor = h.scenes.currentIndex;
        if (action === 'same-scene navigation') navigation = h.scenes.jumpToScene('intro', cursor);
        else h.flow.reset();
    });
    h.events.once('state:loaded', mutate);

    await expectRetiredCheckpointWitness(h.engine.restoreCheckpoint(h.quiet, { restart: false }));
    await navigation;
    await flush();
    expect(mutate).toHaveBeenCalledOnce();
    expect(originalRun?.()).toBe(true);
    expect(h.scenes.currentSceneName).toBe('intro');
    expect(h.scenes.currentIndex).toBe(cursor);
    if (action === 'same-scene navigation') expect(h.scenes.getOwnedNavigation()).not.toBe(adoptedNavigation);
    expect(executions).not.toHaveBeenCalled();
});

it('preserves playback started in state:loaded without returning authority to start over it', async () => {
    const h = await fixture(), release = h.flow.acquireSuspension();
    const originalRun = captureNativeExecutionRunIdentity(h.flow);
    const executions = vi.fn();
    h.events.on('flow:execution', executions);
    let callbackRun: ReturnType<typeof captureNativeExecutionRunIdentity>;
    h.events.once('state:loaded', () => {
        h.engine.start();
        callbackRun = captureNativeExecutionRunIdentity(h.flow);
    });
    try {
        await expectRetiredCheckpointWitness(h.engine.restoreCheckpoint(h.quiet, { restart: false }));
        expect(originalRun?.()).toBe(false);
        expect(callbackRun?.()).toBe(true);
        expect(executions).not.toHaveBeenCalled();
        release();
        await flush();
        expect(callbackRun?.()).toBe(true);
        expect(executions).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ commandType: 'dialogue' }));
        expect(h.flow.currentPresentationSettled).toBe(true);
        expect(h.state.system.dialogue?.text).toBe('First');
    } finally { release(); }
});

it('does not adopt delayed checkpoint audio over newer same-scene navigation', async () => {
    const h = await fixture();
    const { fetch, reply } = deferCheckpointAudio();
    const originalRun = captureNativeExecutionRunIdentity(h.flow);
    const executions = vi.fn(), loaded = vi.fn(), played = library.play.mock.calls.length;
    h.events.on('state:loaded', loaded);
    h.events.on('flow:execution', executions);
    const outcome = Promise.allSettled([h.engine.restoreCheckpoint(h.audible, { restart: false })]);
    try {
        await flush();
        expect(fetch).toHaveBeenCalledOnce();
        expect(fetch.mock.calls[0][0]).toBe(audioUrl);
        expect(h.state.get('route')).toBe('live');
        const beforeNavigation = h.scenes.getOwnedNavigation(), cursor = h.scenes.currentIndex;
        await h.scenes.jumpToScene('intro', cursor);
        const navigation = h.scenes.getOwnedNavigation();
        expect(navigation).not.toBe(beforeNavigation);
        expect(originalRun?.()).toBe(true);

        reply();
        const [result] = await outcome;
        expect(result.status).toBe('rejected');
        await flush();
        expect(h.scenes.getOwnedNavigation()).toBe(navigation);
        expect(h.scenes.currentIndex).toBe(cursor);
        expect(h.state.get('route')).toBe('live');
        expect(h.state.system.dialogue?.text).toBe('Third');
        expect(h.history.getAll().map(entry => entry.text)).toEqual(['First', 'Second', 'Third']);
        expect(h.audio.currentBgmUrl).toBeUndefined();
        expect(library.play).toHaveBeenCalledTimes(played);
        expect(loaded).not.toHaveBeenCalled();
        expect(executions).not.toHaveBeenCalled();
    } finally {
        reply();
        await flush();
    }
});

it.each(['aborted', 'foreign', 'unowned', 'foreign controller'])('leaves an existing checkpoint restore current for a new %s request', async cause => {
    const h = await fixture();
    const { fetch, reply } = deferCheckpointAudio();
    const loaded = vi.fn();
    h.events.on('state:loaded', loaded);
    const outcome = observeRestore(h.engine.restoreCheckpoint(h.audible));
    try {
        await flush();
        expect(fetch).toHaveBeenCalledOnce();
        expect(fetch.mock.calls[0][0]).toBe(audioUrl);
        const request = fetch.mock.calls[0][1]?.signal;
        if (!(request instanceof AbortSignal)) throw new Error('Audio staging did not expose a fetch abort signal.');
        expect(request.aborted).toBe(false);

        const handle = cause.startsWith('foreign') ? Object.freeze({}) : h.quiet;
        const options = { owns: () => cause !== 'unowned', restart: false as const, signal: cause === 'aborted' ? AbortSignal.abort() : undefined };
        const candidate = cause === 'foreign controller' ? h.checkpoints.restore(handle, () => true) : h.engine.restoreCheckpoint(handle, options);
        await expect(candidate).rejects.toThrow();
        expect(request.aborted).toBe(false);
        expect(outcome()).toBeUndefined();
        expect(loaded).not.toHaveBeenCalled();

        reply();
        await flush();
        expect(outcome()).toEqual({ status: 'fulfilled', value: undefined });
        expect(loaded).toHaveBeenCalledOnce();
        expect(h.state.get('route')).toBe('second');
        expect(h.state.system.dialogue?.text).toBe('Second');
        expect(h.flow.currentPresentationSettled).toBe(true);
        expect(h.audio.currentBgmUrl).toBe(audioUrl);
    } finally {
        reply();
        await flush();
    }
});

it.each(['variable', 'history mirror', 'inventory mirror'])('cannot authorize a different %s written during restore ownership checks', async field => {
    const h = await fixture();
    const executions = vi.fn();
    h.events.on('flow:execution', executions);
    await expectRetiredCheckpointWitness(h.engine.restoreCheckpoint(h.quiet, {
        owns: () => {
            if (h.state.get('route') !== 'first') return true;
            if (field === 'variable') h.state.set('route', 'changed after adoption');
            if (field === 'history mirror') h.state.system.history = [];
            if (field === 'inventory mirror') h.state.system.items = ['changed after adoption'];
            return true;
        },
        restart: false,
    }));
    if (field === 'variable') expect(h.state.get('route')).toBe('changed after adoption');
    if (field === 'history mirror') expect(h.state.system.history).toEqual([]);
    if (field === 'inventory mirror') expect(h.state.system.items).toEqual(['changed after adoption']);
    expect(executions).not.toHaveBeenCalled();
});

it('rejects checkpoint startup when cancelling previous audio starts a newer native run', async () => {
    const h = await fixture();
    const { fetch, reply } = deferCheckpointAudio();
    const originalRun = captureNativeExecutionRunIdentity(h.flow);
    const pending = observeRestore(h.engine.restoreCheckpoint(h.audible));
    let newerRun: ReturnType<typeof captureNativeExecutionRunIdentity>;
    try {
        await flush();
        const signal = fetch.mock.calls[0][1]?.signal;
        if (!(signal instanceof AbortSignal)) throw new Error('Audio staging did not expose a fetch abort signal.');
        signal.addEventListener('abort', () => {
            h.engine.start();
            newerRun = captureNativeExecutionRunIdentity(h.flow);
        }, { once: true });
        await expectRetiredCheckpointWitness(h.engine.restoreCheckpoint(h.quiet, { restart: false }));
        await flush();
        expect(pending()?.status).toBe('rejected');
        expect(originalRun?.()).toBe(false);
        expect(newerRun?.()).toBe(true);
        expect(h.state.get('route')).toBe('live');
        expect(h.checkpoints.list()).toHaveLength(3);
    } finally {
        reply();
        await flush();
    }
});

it('keeps a witness retired once the caller ownership check fails', async () => {
    const h = await fixture();
    let owns = true;
    const witness = await h.engine.restoreCheckpoint(h.quiet, { owns: () => owns, restart: false });
    expect(witness.isCurrent()).toBe(true);
    owns = false;
    expect(witness.isCurrent()).toBe(false);
    owns = true;
    expect(witness.isCurrent()).toBe(false);
});

it('cannot revive a witness retired during a nested ownership check', async () => {
    const h = await fixture();
    const result: { witness?: CheckpointRestoreWitness } = {};
    let checking = false, observed: boolean | undefined;
    result.witness = await h.engine.restoreCheckpoint(h.quiet, {
        owns: () => {
            if (!result.witness) return true;
            if (checking) return false;
            checking = true;
            observed = result.witness.isCurrent();
            checking = false;
            return true;
        },
        restart: false,
    });
    expect(result.witness.isCurrent()).toBe(false);
    expect(observed).toBe(false);
    expect(result.witness.isCurrent()).toBe(false);
});

it('cancels only the request linked to the caller signal during delayed audio', async () => {
    const h = await fixture();
    const { fetch, reply } = deferCheckpointAudio();
    const abort = new AbortController(), loaded = vi.fn();
    h.events.on('state:loaded', loaded);
    const pending = Promise.allSettled([h.engine.restoreCheckpoint(h.audible, { restart: false, signal: abort.signal })]);
    try {
        await flush();
        expect(fetch).toHaveBeenCalledOnce();
        const requestSignal = fetch.mock.calls[0][1]?.signal;
        expect(requestSignal?.aborted).toBe(false);
        abort.abort();
        expect(requestSignal?.aborted).toBe(true);
        const [result] = await pending;
        expect(result.status).toBe('rejected');
        expect(h.state.get('route')).toBe('live');
        expect(loaded).not.toHaveBeenCalled();

        const next = await h.engine.restoreCheckpoint(h.quiet, { restart: false });
        reply();
        await flush();
        expect(next.isCurrent()).toBe(true);
        expect(h.state.get('route')).toBe('first');
        expect(loaded).toHaveBeenCalledOnce();
    } finally {
        reply();
        await flush();
    }
});
