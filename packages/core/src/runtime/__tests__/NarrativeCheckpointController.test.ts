import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@pixi/sound', async () => {
    const { createPixiSoundMock } = await import('../../test-utils/pixiSoundMock');
    return { sound: createPixiSoundMock() };
});
import { sound } from '@pixi/sound';
import { Texture } from 'pixi.js';

import type { IStorageProvider } from '../../interfaces/providers';
import type { createPixiSoundMock } from '../../test-utils/pixiSoundMock';
import type { BaseCommand } from '../../types';

import { Engine, type EngineDeps } from '../../Engine';
import { BgmHandler } from '../../handlers/BgmHandler';
import { CallHandler } from '../../handlers/CallHandler';
import { ChoiceHandler } from '../../handlers/ChoiceHandler';
import { DialogueHandler } from '../../handlers/DialogueHandler';
import { ForHandler } from '../../handlers/ForHandler';
import { SetHandler } from '../../handlers/SetHandler';
import { SfxHandler } from '../../handlers/SfxHandler';
import { WaitHandler } from '../../handlers/WaitHandler';
import { AnimationManager } from '../../managers/AnimationManager';
import { getBuiltinStoryAudioCheckpoint } from '../../managers/audio/StoryAudioCheckpoint';
import { AudioManager } from '../../managers/AudioManager';
import { EventBus } from '../../managers/EventBus';
import { EvidenceManager } from '../../managers/EvidenceManager';
import { FlowManager } from '../../managers/FlowManager';
import { HistoryManager } from '../../managers/HistoryManager';
import { OverlayManager } from '../../managers/OverlayManager';
import { ReadProgressManager } from '../../managers/ReadProgressManager';
import { SaveManager, type SaveState } from '../../managers/SaveManager';
import { SceneManager } from '../../managers/SceneManager';
import { StateManager } from '../../managers/StateManager';
import { SchemaRegistry } from '../../schemas';
import { createAssetManagerMock, createDisplayManagerMock, createLoggerMock } from '../../test-utils/audioHarness';
import { CheckpointPanel } from '../../ui/CheckpointPanel';
import { DefaultTheme } from '../../utils/Theme';
import { registerBuiltinCheckpointHandlers } from '../builtinCheckpointSupport';
import { registerEngineDisposal } from '../engineDisposal';
import { readOwnedScene } from '../ownedSceneLayout';

const closers: (() => void)[] = [];
const line = (text: string): BaseCommand => ({ instant: true, lineId: text, speaker: '', text, type: 'dialogue' });
async function fixture(script: BaseCommand[] = [line('First'), line('Second'), line('Third')], nativeOverlay = false, macros: Record<string, BaseCommand[]> = {}, onReadWrite?: () => void) {
    const assets = createAssetManagerMock(), display = createDisplayManagerMock(), events = new EventBus(), logger = createLoggerMock();
    const animations = new AnimationManager(), audio = new AudioManager(), history = new HistoryManager(), items = new EvidenceManager(), readProgress = new ReadProgressManager(onReadWrite ? {
        getItem: () => {}, removeItem: () => {}, setItem: () => { onReadWrite(); },
    } : undefined), state = new StateManager(events);
    items.loadDefinitions({ letter: { description: 'Closed', name: 'Letter', opened: false, type: 'evidence' } }); items.add('letter');
    const scenes = new SceneManager({ assets, events, logger }); scenes.loadOwnedContent({ intro: script }, macros); await scenes.jumpToScene('intro');
    const flow = new FlowManager({ events, handlers: new Map(), logger, scenes });
    const bgm = new BgmHandler(assets, audio, logger, state, events), sfx = new SfxHandler(assets, audio, logger);
    const dialogue = new DialogueHandler(assets, animations, audio, display, events, flow, history, logger, state, { readNamespace: () => 'intro', readProgress, typewriterSpeed: 0 });
    const choice = new ChoiceHandler(display, events, flow);
    const handlers = [bgm, sfx, dialogue, choice, new SetHandler(state), new WaitHandler(), new CallHandler(logger, scenes, flow), new ForHandler(flow)]; registerBuiltinCheckpointHandlers(handlers); flow.registerHandlers(handlers);
    const slots = new Map<string, string>(); const thumbnail = vi.fn<() => string | undefined>(() => {});
    const storage: IStorageProvider = { getItem: key => slots.get(key), removeItem: key => { slots.delete(key); }, setItem: (key, value) => { slots.set(key, value); } };
    const saves = new SaveManager({ captureThumbnailDataUrl: thumbnail, getCurrentSceneName: () => scenes.currentSceneName, getFlowContinuation: () => flow.captureSaveContinuation(), getHistorySnapshot: () => history.serialize(), getLastSavePoint: () => flow.lastSavePoint,
        getStateSnapshot: () => state.state, getSystemSnapshot: () => state.system, logInfo: message => logger.info(message), logWarn: message => logger.warn(message), serializeItems: () => items.serialize() },
    storage);
    const overlay = nativeOverlay ? new OverlayManager({ display, events, overlayConfigProvider: { getConfig: () => ({ backgroundAlpha: 0.9, backgroundColor: 0, buttonAlpha: 1, buttonColor: 0, buttonHeight: 40, buttonHoverColor: 1, buttonSpacing: 10, buttonWidth: 300, fontFamily: 'Arial', fontSize: 20, textColor: 1, uiScale: 1 }) }, overlayLayer: display.layers.overlay, themeProvider: { getTheme: () => DefaultTheme } }) : undefined;
    const engine = new Engine({}, { animations, assets, audio, display, events, flow, history, input: {}, items, notifications: {}, overlay: overlay ?? {}, readProgress, saves, scenes, spritesheets: {}, startScreen: {}, state } as unknown as EngineDeps);
    overlay?.configurePlaybackPause(() => { const flowPause = flow.acquireSuspension(), voicePause = engine.acquireVoicePause(); return () => { flowPause(); voicePause(); }; });
    const checkpoints = engine.checkpoints;
    closers.push(() => { overlay?.destroy(); checkpoints.destroy(); flow.stop(); flow.destroyHandlers(); animations.destroy(); audio.destroy(); });
    return { animations, assets, audio, bgm, checkpoints, dialogue, display, engine, events, flow, history, items, logger, overlay, readProgress, saves, scenes, sfx, slots, state, storage, thumbnail };
}
async function flush() { for (let index = 0; index < 100; index++) await Promise.resolve(); }
afterEach(() => { for (const close of closers.splice(0)) close(); vi.unstubAllGlobals(); });

describe('full narrative interaction checkpoints', () => {
    it.each(['idle', 'another-command', 'direct-dialogue', 'direct-context', 'reset', 'stop', 'source-change'])('handles %s after a genuine reveal deferred by a native command', async outcome => {
        vi.useFakeTimers();
        let another: Promise<void> | undefined, running: Promise<void> | undefined;
        const startWait = () => { running = h.flow.runCommand({ duration: 250, type: 'wait' }); };
        const h = await fixture([line('Only')], false, {}, startWait);
        try {
            h.engine.start(); await flush();
            expect(h.dialogue.getReadSnapshot()?.revealed).toBe(true); expect(h.flow.currentPresentationRevealed).toBe(true);
            expect(h.flow.currentPresentationSettled).toBe(false); expect(h.checkpoints.list()).toHaveLength(0);
            await vi.advanceTimersByTimeAsync(100);
            if (outcome === 'another-command') another = h.flow.runCommand({ duration: 250, type: 'wait' });
            if (outcome === 'direct-dialogue') await h.flow.runCommand(line('Direct replacement'));
            if (outcome === 'direct-context') await h.dialogue.execute(line('Direct replacement') as Parameters<DialogueHandler['execute']>[0], h.flow.currentPresentationContext);
            if (outcome === 'reset') h.dialogue.reset();
            if (outcome === 'stop') h.engine.stop();
            if (outcome === 'source-change') h.scenes.addScene('intro', [line('Replacement')]);
            await vi.advanceTimersByTimeAsync(500); await running; await another; await flush();
            expect(h.checkpoints.list()).toHaveLength(outcome === 'idle' || outcome === 'another-command' ? 1 : 0);
            if (outcome.startsWith('direct-')) { expect(h.flow.currentPresentationRevealed).toBe(false); expect(h.flow.currentPresentationSettled).toBe(false); }
            expect(h.readProgress.hasReadAuthored({ lineId: 'Only', unit: { kind: 'scene', name: 'intro' } })).toBe(true);
        } finally { h.engine.stop(); vi.useRealTimers(); }
    });

    it('stores and loads the complete native primary when storage rejects only its optional history', async () => {
        const h = await fixture(); h.engine.start(); await flush(); await h.flow.playNext(); await flush();
        h.state.set('route', 'saved'); h.items.update('letter', { opaque: { retained: true }, opened: true });
        await h.bgm.execute({ action: 'play', assetUrl: 'saved.wav', loop: false, type: 'bgm', volume: 0.35 });
        await h.bgm.execute({ action: 'pause', type: 'bgm' });
        const write = vi.spyOn(h.storage, 'setItem').mockImplementationOnce(() => { throw new DOMException('full', 'QuotaExceededError'); });
        vi.spyOn(h.logger, 'warn').mockImplementation(() => { throw new Error('Optional diagnostic failed'); });
        expect(h.saves.save(1)).toEqual({ historyOmitted: true });
        expect(write).toHaveBeenCalledTimes(2);
        const [complete, fallback] = write.mock.calls.map(([, value]) => JSON.parse(value) as SaveState);
        expect(complete.rollback?.frames).toHaveLength(2); delete complete.rollback;
        expect(fallback).toEqual(complete); expect(h.slots.get('zerith_save_1')).toBe(write.mock.calls[1][1]);
        const saved = (await h.saves.load(1))!; h.state.set('route', 'changed'); h.items.update('letter', { opened: false });
        h.state.setPersistent('global', 'keep'); h.audio.setVolume('bgm', 0.2);
        await h.engine.applySaveState(saved); await flush();
        expect(h.state.get('route')).toBe('saved'); expect(h.items.get('letter')).toMatchObject({ opaque: { retained: true }, opened: true });
        expect(h.state.getPersistent('global')).toBe('keep'); expect(h.audio.bgmVolume).toBe(0.2);
        expect(getBuiltinStoryAudioCheckpoint(h.audio, { bgm: h.bgm, sfx: h.sfx })!.capture()?.bgm).toMatchObject({ gain: 0.35, loop: false, paused: true });
        expect(h.state.system.dialogue?.text).toBe('Second'); expect(h.checkpoints.list()).toHaveLength(0);
    });

    it.each(['state', 'schema', 'destroy'])('preserves the old slot when a quota provider changes native %s before retry', async change => {
        const h = await fixture(); h.engine.start(); await flush(); h.saves.save(1);
        const accepted = h.slots.get('zerith_save_1'), original = SchemaRegistry.get('dialogue')!;
        const write = vi.spyOn(h.storage, 'setItem').mockImplementationOnce(() => {
            if (change === 'state') h.state.set('newer', true);
            if (change === 'schema') SchemaRegistry.register('dialogue', original.refine(() => false));
            if (change === 'destroy') h.saves.destroy();
            throw new DOMException('full', 'QuotaExceededError');
        });
        try {
            expect(() => h.saves.save(1)).toThrow(/ownership|validation/);
            expect(write).toHaveBeenCalledOnce(); expect(h.slots.get('zerith_save_1')).toBe(accepted);
        } finally { SchemaRegistry.register('dialogue', original); }
    });

    it('loads a nested macro-loop choice suffix and takes a new branch without replaying earlier iterations', async () => {
        vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 1; });
        const h = await fixture([line('Opening'), { name: 'outer', type: 'call' }, line('Tail')], false, {
            inner: [{ options: [{ commands: [{ key: 'route', type: 'set', value: 'left' }, line('Left')], label: 'Left' }, { commands: [{ key: 'route', type: 'set', value: 'right' }, line('Right')], label: 'Right' }], type: 'choice' }],
            outer: [{ body: [{ name: 'inner', type: 'call' }], from: 1, step: 1, to: 2, type: 'for' }],
        });
        h.engine.start(); await flush(); const firstChoice = h.flow.playNext(); await flush();
        h.events.emit('input:choose', 0); await firstChoice; await flush();
        const secondChoice = h.flow.playNext(); await flush(); h.saves.save(1);
        const saved = (await h.saves.load(1))!;
        expect(saved.rollback!.frames).toHaveLength(4); expect(saved.rollback!.units.some(unit => unit.unit.name === 'inner')).toBe(true);
        h.events.emit('input:choose', 0); await secondChoice; await flush();
        await h.engine.applySaveState(saved); await flush();
        expect(h.checkpoints.list()).toHaveLength(4);
        expect(h.flow.currentPresentationContext?.provenance.iterations.at(-1)).toMatchObject({ index: 1, value: 2 });
        expect(h.flow.isRestoringPresentation).toBe(true);
        const release = h.flow.acquireSuspension();
        try { h.saves.save(2); } finally { release(); }
        const resaved = (await h.saves.load(2))!;
        expect(resaved.rollback?.frames.slice(0, -1)).toEqual(saved.rollback!.frames.slice(0, -1));
        expect(resaved.rollback?.frames.at(-1)?.payload).toEqual(saved.rollback!.frames.at(-1)?.payload);
        await h.engine.applySaveState(resaved); await flush();
        expect(h.checkpoints.list()).toHaveLength(4);
        h.events.emit('input:choose', 1); await flush(); await h.flow.playNext(); await flush();
        expect(h.state.get('route')).toBe('right');
        expect(h.history.getAll().map(entry => entry.text)).toEqual(['Opening', 'Left', 'Right', 'Tail']);
    });

    it('loads portable history with the current primary at its tail and preserves it across next and Back', async () => {
        const h = await fixture(); h.state.set('route', 'opening'); h.engine.start(); await flush();
        h.items.update('letter', { opened: true }); h.state.set('route', 'saved'); await h.flow.playNext(); await flush();
        h.saves.save(1); const saved = (await h.saves.load(1))!;
        expect(saved.rollback?.frames.map(frame => frame.metadata.text)).toEqual(['First', 'Second']);
        h.state.setPersistent('global', 'keep'); h.audio.setVolume('sfx', 0.2); await h.flow.playNext(); await flush();
        await h.engine.applySaveState(saved); await flush();
        expect(h.checkpoints.list().map(entry => entry.metadata.text)).toEqual(['First', 'Second']);
        expect(h.state.system.dialogue?.text).toBe('Second');
        const { layout } = readOwnedScene(h.scenes.captureOwnedScene());
        expect(h.scenes.getCommandProvenance(0)).toBe(layout.entries[0].provenance);
        await h.flow.playNext(); await flush();
        expect(h.checkpoints.list().map(entry => entry.metadata.text)).toEqual(['First', 'Second', 'Third']);
        await h.engine.restoreCheckpoint(h.checkpoints.backTarget()!); await flush();
        expect(h.state.system.dialogue?.text).toBe('Second'); expect(h.state.get('route')).toBe('saved');
        expect(h.items.get('letter')?.opened).toBe(true); expect(h.state.getPersistent('global')).toBe('keep'); expect(h.audio.sfxVolume).toBe(0.2);
        await h.engine.restoreCheckpoint(h.checkpoints.backTarget()!); await flush();
        expect(h.state.system.dialogue?.text).toBe('First'); expect(h.state.get('route')).toBe('opening'); expect(h.items.get('letter')?.opened).toBe(false);
        expect(h.readProgress.hasReadAuthored({ lineId: 'Third', unit: { kind: 'scene', name: 'intro' } })).toBe(true);
    });

    it.each(['current', 'missing history', 'new navigation'])('re-saves an injected choice with %s', async kind => {
        vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 1; });
        const h = await fixture(); h.engine.start(); await flush();
        h.flow.injectCommands([{ options: [{ commands: [line('Left')], label: 'Left' }, { commands: [line('Right')], label: 'Right' }], type: 'choice' }]);
        const choosing = h.flow.playNext(); await flush();
        expect(h.flow.currentPresentationContext?.provenance.origin.kind).toBe('unknown');
        h.saves.save(1);
        const saved = (await h.saves.load(1))!;
        expect(saved.rollback?.frames.map(frame => frame.metadata.text)).toEqual(['First', 'Choice']);
        if (kind === 'missing history') delete saved.rollback;
        await h.engine.applySaveState(saved); await choosing; await flush();
        expect(h.flow.currentPresentationContext?.provenance.origin.kind).toBe('unknown');
        expect(h.flow.isRestoringPresentation).toBe(true);
        if (kind === 'new navigation') await h.scenes.jumpToScene('intro', h.scenes.currentIndex);
        h.saves.save(2);
        const resaved = (await h.saves.load(2))!;
        expect(resaved.rollback?.frames.map(frame => frame.metadata.text)).toEqual(kind === 'current' ? ['First', 'Choice'] : undefined);
    });

    it.each(['cycle', 'accessor', 'oversize', 'stale source', 'inventory', 'audio', 'reference', 'tail removed', 'primary changed', 'tail changed', 'tail cursor'])('discards %s optional history while restoring the valid primary', async kind => {
        const h = await fixture(); h.engine.start(); await flush(); await h.flow.playNext(); await flush();
        h.saves.save(1); const saved = (await h.saves.load(1))!; const getter = vi.fn(() => saved.rollback);
        saved.state.recovered = true;
        if (kind !== 'primary changed') saved.rollback!.frames.at(-1)!.payload.state.recovered = true;
        const corruptions: Record<string, () => void> = {
            accessor: () => { Object.defineProperty(saved, 'rollback', { enumerable: true, get: getter }); },
            audio: () => { Reflect.set(saved.rollback!.frames[0].resources.audio, 'version', 99); },
            cycle: () => { const cycle: Record<string, unknown> = {}; cycle.self = cycle; Reflect.set(saved, 'rollback', cycle); },
            inventory: () => { saved.rollback!.frames[0].payload.items.push(saved.rollback!.frames[0].payload.items[0]); },
            oversize: () => { Reflect.set(saved, 'rollback', { huge: 'x'.repeat(8 * 1024 * 1024) }); },
            'primary changed': () => {},
            reference: () => { saved.rollback!.frames[0].source = 99; },
            'stale source': () => { saved.rollback!.sources[0].sourceFingerprint = 'stale'; },
            'tail changed': () => { saved.rollback!.frames.at(-1)!.payload.state.forged = true; },
            'tail cursor': () => { saved.rollback!.frames.at(-1)!.continuation.nextIndex = 0; },
            'tail removed': () => { saved.rollback!.frames.pop(); },
        };
        corruptions[kind]();
        await h.flow.playNext(); await flush();
        const warn = vi.spyOn(h.engine.logger, 'warn').mockImplementation(() => {});
        await h.engine.applySaveState(saved); await flush();
        expect(h.state.get('recovered')).toBe(true); expect(h.state.system.dialogue?.text).toBe('Second');
        expect(h.checkpoints.list()).toHaveLength(0); expect(getter).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('Optional checkpoint history')); warn.mockRestore();
    });

    it.each(['version', 'non-finite number', 'decoder accessor'])('defers discarded %s storage history diagnostics until the primary is actually restored', async corruption => {
        const h = await fixture(); h.engine.start(); await flush(); h.saves.save(1);
        const slot = h.slots.get('zerith_save_1')!;
        const raw = JSON.parse(slot) as import('../../managers/SaveManager').SaveState;
        const getter = vi.fn(() => true);
        if (corruption === 'version') {
            Reflect.set(raw.rollback!, 'version', 99);
            h.slots.set('zerith_save_1', JSON.stringify(raw));
        } else if (corruption === 'non-finite number') {
            raw.rollback!.frames[0].payload.state.overflow = '__overflow__';
            h.slots.set('zerith_save_1', JSON.stringify(raw).replace('"__overflow__"', '1e999'));
        } else {
            Object.defineProperty(raw.rollback!.frames[0].payload.state, 'injected', { enumerable: true, get: getter });
        }
        const warn = vi.spyOn(h.engine.logger, 'warn').mockImplementation(() => {});
        const nativeParse = JSON.parse;
        const decoder = corruption === 'decoder accessor' ? vi.spyOn(JSON, 'parse').mockImplementation((text, reviver) => text === slot ? raw : nativeParse(text, reviver) as unknown) : undefined;
        expect(h.saves.getMeta(1)?.previewText).toBe('First');
        const saved = await h.saves.load(1).finally(() => decoder?.mockRestore());
        expect(saved).toBeDefined(); expect(saved?.rollback).toBeUndefined(); expect(warn).not.toHaveBeenCalled(); expect(getter).not.toHaveBeenCalled();
        await h.engine.applySaveState(saved!); await flush();
        expect(h.state.system.dialogue?.text).toBe('First'); expect(h.checkpoints.list()).toHaveLength(0);
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('Optional checkpoint history')); warn.mockRestore();
    });

    it('accepts native wait resets while refusing a replaced wait implementation', async () => {
        const h = await fixture(); h.engine.start(); await flush();
        const wait = h.flow.getHandler('wait') as WaitHandler; wait.reset();
        expect(h.checkpoints.list()).toHaveLength(1);
        Reflect.set(wait, 'execute', () => Promise.resolve());
        expect(h.checkpoints.list()).toHaveLength(0);
    });
    it('preserves the actual native checkpoint menu through Engine cleanup and awaited portrait restoration', async () => {
        const h = await fixture(undefined, true); h.engine.start(); await flush();
        h.checkpoints.clear(); h.state.system.dialogue!.portraitUrl = 'hero.png'; h.checkpoints.capture();
        await h.flow.playNext(); await flush();
        let finish!: (texture: Texture) => void;
        vi.spyOn(h.assets, 'load').mockImplementationOnce(<T>() => new Promise<Texture>(resolve => { finish = resolve; }) as Promise<T>);
        const overlay = h.overlay!, panel = new CheckpointPanel(h.engine, overlay, { show: vi.fn() });
        overlay.registerPanel(panel); overlay.open(); overlay.showPanel(panel);
        const roots = [...h.display.layers.overlay.children];
        overlay.focus.navigate('down'); overlay.focus.confirm(); await flush();
        expect(finish).toBeTypeOf('function'); expect(h.state.system.dialogue?.text).toBe('First');
        expect(overlay.isOpen).toBe(true); expect(h.display.layers.overlay.children).toEqual(roots);
        expect(roots.every(root => !root.destroyed)).toBe(true);
        overlay.close(); expect(overlay.isOpen).toBe(true);
        finish(Texture.EMPTY); await flush();
        expect(overlay.isOpen).toBe(false); expect(h.checkpoints.list()).toHaveLength(1);
    });

    it('keeps native destroy ownership while disposing all resources before managers despite cleanup failure', async () => {
        const h = await fixture(); const calls: string[] = [];
        const stop = vi.spyOn(h.flow, 'stop').mockImplementation(() => { calls.push('flow'); });
        const audio = vi.spyOn(h.audio, 'destroy');
        const error = vi.spyOn(h.engine.logger, 'error').mockImplementation(() => {});
        registerEngineDisposal(h.engine, () => { calls.push('first'); throw new Error('cleanup failed'); });
        registerEngineDisposal(h.engine, () => { calls.push('second'); });
        h.events.on('checkpoint:changed', () => { throw new Error('checkpoint listener failed'); });
        expect(Object.hasOwn(h.engine, 'destroy')).toBe(false);
        h.engine.destroy(); h.engine.destroy(); await flush();
        expect(calls.slice(0, 3)).toEqual(['first', 'second', 'flow']);
        expect(audio).toHaveBeenCalledOnce(); expect(error).toHaveBeenCalledWith(expect.stringContaining('resources'));
        stop.mockRestore(); audio.mockRestore(); error.mockRestore();
    });

    it.each(['asset failure', 'newer operation'])('keeps the actual native menu usable after %s following model adoption', async mode => {
        const h = await fixture(undefined, true); h.engine.start(); await flush();
        h.checkpoints.clear(); h.state.system.dialogue!.portraitUrl = 'hero.png'; h.checkpoints.capture();
        await h.flow.playNext(); await flush();
        let fail!: (error: Error) => void, finish!: (texture: Texture) => void;
        vi.spyOn(h.assets, 'load').mockImplementationOnce(<T>() => new Promise<Texture>((resolve, reject) => { finish = resolve; fail = reject; }) as Promise<T>);
        const notifications = { show: vi.fn() }, overlay = h.overlay!;
        const panel = new CheckpointPanel(h.engine, overlay, notifications);
        overlay.registerPanel(panel); overlay.open(); overlay.showPanel(panel);
        const roots = [...h.display.layers.overlay.children];
        overlay.focus.navigate('down'); overlay.focus.confirm(); await flush();
        expect(h.state.system.dialogue?.text).toBe('First'); expect(h.checkpoints.list()).toHaveLength(1);
        if (mode === 'asset failure') fail(new Error('portrait unavailable'));
        else { h.engine.stop(); finish(Texture.EMPTY); }
        await flush();
        expect(notifications.show).toHaveBeenCalledOnce(); expect(overlay.isOpen).toBe(true);
        expect(h.display.layers.overlay.children).toEqual(roots); expect(roots.every(root => !root.destroyed)).toBe(true);
        expect(h.checkpoints.list()).toHaveLength(mode === 'asset failure' ? 1 : 0);
        expect(overlay.focus.count).toBe(mode === 'asset failure' ? 2 : 1);
        overlay.close(); expect(overlay.isOpen).toBe(false);
    });
    it('captures revealed interactions once and rolls back full inventory/state/history without global progress or preferences', async () => {
        const h = await fixture(); h.state.set('route', 'first'); h.state.setPersistent('global', 'keep');
        h.engine.start(); await flush();
        expect(h.checkpoints.unavailableReason).toBeUndefined(); expect(h.checkpoints.list()).toHaveLength(1);
        const first = h.checkpoints.list()[0].handle;
        h.items.update('letter', { description: 'Opened', opened: true }); h.state.set('route', 'second');
        await h.flow.playNext(); await flush(); expect(h.checkpoints.list()).toHaveLength(2);
        h.audio.setVolume('bgm', 0.25);
        await h.engine.restoreCheckpoint(first); await flush();
        expect(h.state.get('route')).toBe('first'); expect(h.items.get('letter')).toMatchObject({ description: 'Closed', opened: false });
        expect(h.history.getAll().map(entry => entry.text)).toEqual(['First']); expect(h.state.getPersistent('global')).toBe('keep');
        expect(h.readProgress.hasReadAuthored({ lineId: 'Second', unit: { kind: 'scene', name: 'intro' } })).toBe(true); expect(h.audio.bgmVolume).toBe(0.25);
        expect(h.checkpoints.list()).toHaveLength(1); expect(h.checkpoints.backTarget()).toBeUndefined();
        await h.flow.playNext(); await flush(); expect(h.checkpoints.list()).toHaveLength(2); expect(h.checkpoints.backTarget()).toBe(first);
    });

    it('captures shown choices before selection and permits a new branch after restore', async () => {
        vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 1; });
        const h = await fixture([line('Opening'), { options: [{ commands: [{ key: 'route', type: 'set', value: 'left' }, line('Left')], label: 'Left' }, { commands: [{ key: 'route', type: 'set', value: 'right' }, line('Right')], label: 'Right' }], type: 'choice' }]);
        h.engine.start(); await flush();
        const choosing = h.flow.playNext(); await flush();
        expect(h.checkpoints.list()).toHaveLength(2); const choice = h.checkpoints.list()[1].handle;
        h.events.emit('input:choose', 0); await choosing; await flush();
        expect(h.state.get('route')).toBe('left'); expect(h.checkpoints.list()).toHaveLength(3);
        await h.engine.restoreCheckpoint(choice); await flush();
        expect(h.state.get('route')).toBeUndefined(); expect(h.checkpoints.list()).toHaveLength(2);
        h.state.set('afterBack', true);
        h.saves.save(1);
        const resaved = (await h.saves.load(1))!;
        expect(resaved.rollback?.frames.map(frame => frame.metadata.text)).toEqual(['Opening', 'Choice']);
        expect(resaved.rollback?.frames.map(frame => frame.payload.state)).toEqual([{}, { afterBack: true }]);
        h.events.emit('input:choose', 1); await flush();
        expect(h.state.get('route')).toBe('right'); expect(h.history.getAll().map(entry => entry.text)).toEqual(['Opening', 'Right']);
        expect(h.checkpoints.list()).toHaveLength(3);
    });

    it('retains at most128 frames and expires prior sources when content is replaced', async () => {
        const h = await fixture(Array.from({ length: 131 }, (_, index) => line(`Line ${index}`)));
        h.engine.start(); await flush();
        const first = h.checkpoints.list()[0].handle;
        for (let index = 1; index < 131; index++) { await h.flow.playNext(); await flush(); }
        expect(h.checkpoints.list()).toHaveLength(128); expect(h.checkpoints.list().some(entry => entry.handle === first)).toBe(false);
        expect(h.checkpoints.stats().logicalBytes).toBeLessThanOrEqual(32 * 1024 * 1024);
        h.scenes.addScene('intro', [line('Replacement')]); expect(h.checkpoints.list()).toHaveLength(0);
        await expect(h.engine.restoreCheckpoint(first)).rejects.toThrow('expired');
    });

    it('refuses an unknown plugin handler and finite effects without capturing stale state', async () => {
        const h = await fixture(); h.flow.registerHandler({ autoNext: true, execute: () => {}, type: 'plugin' });
        h.engine.start(); await flush(); expect(h.checkpoints.list()).toHaveLength(0); expect(h.checkpoints.unavailableReason).toContain("'plugin'");
        await h.flow.unregisterHandler('plugin');
        const pending = h.animations.to({ x: 0 }, { duration: 100, x: 1 });
        expect(() => h.checkpoints.capture()).toThrow('finite'); expect(h.checkpoints.list()).toHaveLength(0);
        h.animations.clear(); await pending;
        h.checkpoints.capture(); expect(h.checkpoints.list()).toHaveLength(1);
    });

    it('restores portable BGM and looping effects without replaying legacy URL notifications', async () => {
        const h = await fixture();
        vi.spyOn(h.assets, 'load').mockResolvedValue({ cues: { rain: { loop: true, start: 0, volume: 0.5 } }, source: 'rain.wav' });
        await h.bgm.execute({ action: 'play', assetUrl: 'music.wav', loop: false, type: 'bgm', volume: 0.4 });
        await h.sfx.execute({ assetUrl: 'sheet.json:rain', type: 'sfx', volume: 0.7 });
        h.engine.start(); await flush(); const first = h.checkpoints.list()[0].handle;
        await h.bgm.execute({ action: 'play', assetUrl: 'other.wav', type: 'bgm' }); await h.flow.playNext(); await flush();
        await h.engine.restoreCheckpoint(first); await flush();
        const audio = getBuiltinStoryAudioCheckpoint(h.audio, { bgm: h.bgm, sfx: h.sfx })!.capture();
        expect(audio?.bgm).toMatchObject({ gain: 0.4, loop: false, source: { kind: 'url', url: 'music.wav' } });
        expect(audio?.sfx).toEqual([{ cueGain: 0.5, gain: 0.7, loop: true, paused: false, source: { cue: 'rain', kind: 'cue', sheet: 'sheet.json', source: 'rain.wav' }, start: 0 }]);
        expect(h.checkpoints.list()).toHaveLength(1);
    });

    it('captures the same settled interaction once finite effects finish', async () => {
        const h = await fixture();
        const pending = h.animations.to({ x: 0 }, { duration: 100, x: 1 });
        h.engine.start(); await flush();
        expect(h.checkpoints.list()).toHaveLength(0); expect(h.checkpoints.unavailableReason).toContain('finite');
        h.animations.clear(); await pending;
        await new Promise(resolve => setTimeout(resolve, 80));
        expect(h.checkpoints.list()).toHaveLength(1);
        expect(h.checkpoints.unavailableReason).toBeUndefined();
    });

    it('refuses an earlier frame when a handler without a checkpoint codec is added', async () => {
        const h = await fixture(); h.engine.start(); await flush(); const first = h.checkpoints.list()[0].handle;
        await h.flow.playNext(); await flush(); h.state.set('keep', true);
        h.flow.registerHandler({ autoNext: true, execute: () => {}, type: 'plugin.extra' });
        await expect(h.engine.restoreCheckpoint(first)).rejects.toThrow('expired');
        expect(h.checkpoints.list()).toHaveLength(0);
        expect(h.state.get('keep')).toBe(true); expect(h.state.system.dialogue?.text).toBe('Second');
    });

    it('refuses a replaced builtin dependency before capture', async () => {
        const h = await fixture(); Reflect.set(h.flow.getHandler('set')!, 'state', new StateManager(h.events));
        h.engine.start(); await flush(); expect(h.checkpoints.list()).toHaveLength(0);
        expect(h.checkpoints.unavailableReason).toContain("'set'");
    });

    it('includes builtin dependency proofs after fresh schema callbacks before any model adoption', async () => {
        const h = await fixture(); h.state.system.background = 'existing.png'; h.engine.start(); await flush();
        const first = h.checkpoints.list()[0].handle; await h.flow.playNext(); await flush();
        let armed = false, calls = 0, changed = false;
        const previous = SchemaRegistry.get('dialogue')!;
        SchemaRegistry.register('dialogue', previous.refine(() => {
            if (armed) { armed = false; changed = true; Reflect.set(h.flow.getHandler('set')!, 'state', new StateManager(h.events)); }
            return true;
        }));
        vi.spyOn(h.assets, 'preloadSceneAssets').mockImplementation(() => { if (++calls === 2) armed = true; return Promise.resolve(); });
        try {
            await expect(h.engine.restoreCheckpoint(first)).rejects.toThrow(/ownership|handler/);
            expect(changed).toBe(true); expect(h.state.system.dialogue?.text).toBe('Second'); expect(h.checkpoints.list()).toHaveLength(0);
        } finally { SchemaRegistry.register('dialogue', previous); }
    });

    it('does not let a replaced animation query conceal pending native work', async () => {
        const h = await fixture(); const pending = h.animations.to({ x: 0 }, { duration: 100, x: 1 });
        Object.defineProperty(h.animations, 'hasPendingFiniteEffects', { configurable: true, value: () => false });
        try { h.engine.start(); await flush(); expect(h.checkpoints.list()).toHaveLength(0); }
        finally { Reflect.deleteProperty(h.animations, 'hasPendingFiniteEffects'); h.animations.clear(); await pending; }
    });

    it('refuses changed catalog accounting methods before retaining a frame', async () => {
        const h = await fixture(); const catalog = h.scenes.getOwnedContent()!;
        const resources = vi.spyOn(catalog, 'resources').mockReturnValue([]);
        try {
            h.engine.start(); await flush(); expect(h.checkpoints.list()).toHaveLength(0);
            expect(h.checkpoints.unavailableReason).toContain('bindings'); expect(resources).not.toHaveBeenCalled();
        } finally { resources.mockRestore(); }
    });

    it('refuses a replaced scene capture method without invoking it', async () => {
        const h = await fixture(); const capture = vi.spyOn(h.scenes, 'captureOwnedScene');
        try { h.engine.start(); await flush(); expect(h.checkpoints.list()).toHaveLength(0); expect(capture).not.toHaveBeenCalled(); }
        finally { capture.mockRestore(); }
    });

    it('prunes the abandoned future at model adoption even when later portrait decoding fails', async () => {
        const h = await fixture(); h.engine.start(); await flush(); h.checkpoints.clear();
        const cleared = vi.fn();
        h.engine.events.on('presentation:cleared', cleared);
        h.state.system.dialogue!.portraitUrl = 'missing.png'; const first = h.checkpoints.capture();
        await h.flow.playNext(); await flush(); expect(h.checkpoints.list()).toHaveLength(2);
        vi.spyOn(h.assets, 'load').mockRejectedValue(new Error('Decode failed'));
        await expect(h.engine.restoreCheckpoint(first)).rejects.toThrow('Narrative state was restored');
        expect(cleared).toHaveBeenCalledOnce();
        expect(h.state.system.dialogue?.text).toBe('First'); expect(h.checkpoints.list().map(entry => entry.handle)).toEqual([first]);
        expect(h.checkpoints.backTarget()).toBeUndefined();
    });

    it('uses captured native source proofs when later prototype changes try to keep expired frames alive', async () => {
        const h = await fixture(); h.engine.start(); await flush(); const current = vi.spyOn(FlowManager.prototype, 'isContinuationCheckpointCurrent').mockReturnValue(true);
        try { h.scenes.addScene('intro', [line('Replacement')]); expect(h.checkpoints.list()).toHaveLength(0); }
        finally { current.mockRestore(); }
    });

    it('round-trips full inventory payload and portable paused audio through new primary saves', async () => {
        const h = await fixture(); h.engine.start(); await flush();
        h.items.update('letter', { description: 'Opened', opaque: { route: 'left' }, opened: true }); h.state.set('route', 'saved');
        await h.bgm.execute({ action: 'play', assetUrl: 'saved.wav', loop: false, type: 'bgm', volume: 0.35 });
        await h.bgm.execute({ action: 'pause', type: 'bgm' }); h.saves.save(1);
        const saved = await h.saves.load(1); expect(saved?.saveSchemaVersion).toBe(3);
        expect(saved?.narrative?.items[0]).toMatchObject({ opaque: { route: 'left' }, opened: true });
        h.items.update('letter', { opened: false }); h.state.set('route', 'changed'); h.state.setPersistent('global', 'keep');
        h.audio.setVolume('bgm', 0.2); await h.flow.playNext(); await flush();
        await h.engine.applySaveState(saved!); await flush();
        expect(h.items.get('letter')).toMatchObject({ description: 'Opened', opaque: { route: 'left' }, opened: true });
        expect(h.state.get('route')).toBe('saved'); expect(h.state.getPersistent('global')).toBe('keep'); expect(h.audio.bgmVolume).toBe(0.2);
        expect(h.history.getAll().map(entry => entry.text)).toEqual(['First']); expect(h.readProgress.hasReadAuthored({ lineId: 'Second', unit: { kind: 'scene', name: 'intro' } })).toBe(true);
        expect(getBuiltinStoryAudioCheckpoint(h.audio, { bgm: h.bgm, sfx: h.sfx })!.capture()?.bgm).toMatchObject({ gain: 0.35, loop: false, paused: true, source: { kind: 'url', url: 'saved.wav' } });
    });

    it('preserves an existing slot when a thumbnail callback changes captured native inventory', async () => {
        const h = await fixture(); h.engine.start(); await flush(); h.saves.save(1); const original = h.slots.get('zerith_save_1');
        h.thumbnail.mockImplementation(() => { h.items.update('letter', { opened: true }); return; });
        expect(() => h.saves.save(1)).toThrow('ownership'); expect(h.slots.get('zerith_save_1')).toBe(original);
    });

    it('keeps full manual saves available for the explicit mutable scene API', async () => {
        const h = await fixture(); h.scenes.loadScenes({ intro: [line('Mutable')] }); await h.scenes.jumpToScene('intro');
        h.engine.start(); await flush(); expect(h.checkpoints.list()).toHaveLength(0);
        h.items.update('letter', { opened: true }); h.saves.save(1);
        const saved = await h.saves.load(1); expect(saved?.narrative?.items[0].opened).toBe(true);
        h.items.update('letter', { opened: false }); await h.engine.applySaveState(saved!); await flush();
        expect(h.items.get('letter')?.opened).toBe(true); expect(h.state.system.dialogue?.text).toBe('Mutable');
    });

    it('rechecks builtin dependencies after the final fresh save schema callback', async () => {
        const h = await fixture(); h.engine.start(); await flush(); h.saves.save(1); const original = h.slots.get('zerith_save_1');
        const previous = SchemaRegistry.get('dialogue')!; let armed = false, changed = false;
        h.thumbnail.mockImplementation(() => { armed = true; return; });
        SchemaRegistry.register('dialogue', previous.refine(() => {
            if (armed) { armed = false; changed = true; Reflect.set(h.flow.getHandler('set')!, 'state', new StateManager(h.events)); }
            return true;
        }));
        try { expect(() => h.saves.save(1)).toThrow('ownership'); expect(changed).toBe(true); expect(h.slots.get('zerith_save_1')).toBe(original); }
        finally { SchemaRegistry.register('dialogue', previous); }
    });

    it('refuses corrupted full narrative data rather than silently restoring IDs-only inventory', async () => {
        const h = await fixture(); h.engine.start(); await flush(); h.saves.save(1);
        const saved = await h.saves.load(1); saved!.narrative!.items.push(saved!.narrative!.items[0]);
        h.slots.set('zerith_save_1', JSON.stringify(saved));
        expect(await h.saves.load(1)).toBeUndefined();
        await expect(h.engine.applySaveState(saved!)).rejects.toThrow('inventory'); expect(h.state.system.dialogue?.text).toBe('First');
    });

    it.each(['stop', 'newer'] as const)('cancels staged primary audio promptly on %s without waiting for the decoder', async action => {
        const h = await fixture(); h.engine.start(); await flush();
        await h.bgm.execute({ action: 'play', assetUrl: 'saved.wav', type: 'bgm' }); h.saves.save(1);
        const saved = (await h.saves.load(1))!; h.state.set('keep', true);
        const library = sound as unknown as ReturnType<typeof createPixiSoundMock>;
        const add = library.add.getMockImplementation()!; let complete!: () => void;
        library.add.mockImplementationOnce((alias, options) => {
            const resource = add(alias, { ...options, loaded: undefined }); resource.isLoaded = false;
            complete = () => { resource.isLoaded = true; options.loaded?.(); };
            return resource;
        });
        const pending = h.engine.applySaveState(saved).catch((error: unknown) => error);
        await flush(); expect(complete).toBeTypeOf('function');
        try {
            if (action === 'stop') h.engine.stop();
            else await h.engine.applySaveState({ ...saved, narrative: { audio: { sfx: [], version: 1 }, items: saved.narrative!.items, version: 1 }, state: { newer: true } });
            const failure: unknown = await pending; expect(failure).toBeInstanceOf(Error); expect((failure as Error).message).toContain('cancelled');
            if (action === 'stop') expect(h.state.get('keep')).toBe(true);
            else expect(h.state.state).toEqual({ newer: true });
        } finally { complete(); await flush(); }
    });
});
