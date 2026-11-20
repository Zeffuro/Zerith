import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@pixi/sound', async () => {
    const { createPixiSoundMock } = await import('../../test-utils/pixiSoundMock');
    return { sound: createPixiSoundMock() };
});
import { sound } from '@pixi/sound';

import type { createPixiSoundMock, MockMediaInstance } from '../../test-utils/pixiSoundMock';
import type { OwnedStoryRequest } from '../audio/OwnedStoryAudio';

import { BgmHandler } from '../../handlers/BgmHandler';
import { SfxHandler } from '../../handlers/SfxHandler';
import { capturePresentationRestoreOwners, isPresentationRestoreCurrent, retirePresentationRestoreOwners } from '../../runtime/presentationRestoreOwnership';
import { createAssetManagerMock, createEventBusMock, createLoggerMock, createStateManagerMock } from '../../test-utils/audioHarness';
import { getBuiltinStoryAudioCheckpoint, isPreparedStoryAudioCurrent } from '../audio/StoryAudioCheckpoint';
import { AudioManager } from '../AudioManager';

const library = sound as unknown as ReturnType<typeof createPixiSoundMock>;
const add = library.add.getMockImplementation()!;
const play = library.play.getMockImplementation()!;
const managers = new Set<AudioManager>();
const completions: (() => void)[] = [];
function completeLoads() { for (const finish of completions.splice(0)) finish(); }
function delayLoads() {
    library.add.mockImplementation((alias, options) => {
        const resource = add(alias, { ...options, loaded: undefined });
        resource.isLoaded = false;
        completions.push(() => { resource.isLoaded = true; options.loaded?.(); });
        return resource;
    });
}
function fixture() {
    const audio = new AudioManager(); managers.add(audio);
    const assets = createAssetManagerMock();
    const events = createEventBusMock();
    const state = createStateManagerMock();
    const bgm = new BgmHandler(assets, audio, createLoggerMock(), state, events);
    const sfx = new SfxHandler(assets, audio, createLoggerMock());
    return { assets, audio, bgm, events, sfx, state };
}
async function flush() { for (let index = 0; index < 12; index++) await Promise.resolve(); }
beforeEach(() => { vi.clearAllMocks(); library.add.mockImplementation(add); library.play.mockImplementation(play); library.removeAll(); });
afterEach(async () => { for (const manager of managers) manager.destroy(); managers.clear(); completeLoads(); await flush(); });

describe('pure audio presentation retirement', () => {
    it.each(['bgm', 'sfx', 'cue', 'sheet', 'blip'] as const)('prevents pending direct %s admission without reset', async kind => {
        const { audio } = fixture();
        await audio.loadAudiosheet('existing', { cues: { hit: { start: 0 } }, source: '/clip.wav' }, { preload: false });
        delayLoads();
        const controller = new AbortController(); const aborted = vi.fn();
        controller.signal.addEventListener('abort', aborted);
        let pending: Promise<void>;
        switch (kind) {
            case 'bgm': { pending = audio.playBgm('/clip.wav', true, 1, { signal: controller.signal }); break;
            }
            case 'blip': { pending = audio.playVoice('/clip.wav'); break;
            }
            case 'cue': { pending = audio.playCue('existing', 'hit', { signal: controller.signal }); break;
            }
            case 'sfx': { pending = audio.playSfx('/clip.wav', 1, { signal: controller.signal }); break;
            }
            case 'sheet': { pending = audio.loadAudiosheet('pending', { cues: { hit: { start: 0 } }, source: '/clip.wav' }, { signal: controller.signal }); break;
            }
        }
        const scope = capturePresentationRestoreOwners([audio]);
        expect(isPresentationRestoreCurrent(scope)).toBe(true);
        retirePresentationRestoreOwners(scope);
        expect(aborted).not.toHaveBeenCalled();
        expect(controller.signal.aborted).toBe(false);
        completeLoads(); await pending;
        expect(library.play).not.toHaveBeenCalled();
        if (kind === 'sheet') await expect(audio.playCue('pending', 'hit')).rejects.toThrow('not loaded');
    });

    it.each(['bgm', 'sfx'] as const)('fences pending managed %s asset resolution before backend admission', async kind => {
        const { assets, audio, bgm, sfx } = fixture();
        let finish!: (url: string) => void;
        assets.resolve = () => new Promise(resolve => { finish = resolve; });
        const pending = kind === 'bgm' ? bgm.execute({ action: 'play', assetUrl: '/old.wav', type: 'bgm' }) : sfx.execute({ assetUrl: '/old.wav', type: 'sfx' });
        const scope = capturePresentationRestoreOwners([audio, bgm, sfx]);
        retirePresentationRestoreOwners(scope);
        finish('/old.wav'); await pending;
        expect(library.add).not.toHaveBeenCalled(); expect(library.play).not.toHaveBeenCalled();
    });

    it('retires loading voice without inline completion, abort, events, or backend calls', async () => {
        const { audio, events } = fixture(); delayLoads();
        const controller = new AbortController(); const aborted = vi.fn();
        controller.signal.addEventListener('abort', aborted);
        const voice = audio.playVoiceLine('/old-voice.wav', { signal: controller.signal });
        const finished = vi.fn(); void voice.finished.then(finished);
        const scope = capturePresentationRestoreOwners([audio]);
        const addCount = library.add.mock.calls.length;
        retirePresentationRestoreOwners(scope);
        expect(voice.state).toBe('stopped');
        await flush();
        expect(finished).not.toHaveBeenCalled(); expect(aborted).not.toHaveBeenCalled();
        // eslint-disable-next-line @typescript-eslint/unbound-method
        expect(events.emit).not.toHaveBeenCalled(); expect(library.play).not.toHaveBeenCalled();
        expect(library.add).toHaveBeenCalledTimes(addCount); expect(library.remove).not.toHaveBeenCalled();
        completeLoads(); await expect(voice.finished).resolves.toEqual({ reason: 'stopped' });
        expect(library.play).not.toHaveBeenCalled();
    });

    it('keeps physical active audio and the prepared proof identical across pure retirement', async () => {
        const { assets, audio, bgm, sfx } = fixture();
        await bgm.execute({ action: 'play', assetUrl: '/music.wav', type: 'bgm', volume: 0.4 });
        await audio.playSfx('/rain.wav', 0.8, { loop: true, source: { kind: 'url', url: '/rain.wav' } });
        const voice = audio.playVoiceLine('/voice.wav'); await flush();
        const checkpoint = getBuiltinStoryAudioCheckpoint(audio, { bgm, sfx })!;
        const data = checkpoint.capture();
        const prepared = await checkpoint.prepare(data, { assets, owns: () => true, signal: new AbortController().signal });
        const scope = capturePresentationRestoreOwners([audio, bgm, sfx]);
        const physical = Object.getOwnPropertyDescriptor(audio, 'activeBgm')!.value as OwnedStoryRequest;
        const plays = library.play.mock.calls.length, removes = library.remove.mock.calls.length;
        retirePresentationRestoreOwners(scope);
        expect(physical.active).toBe(false); expect(physical.playing).toBe(true); expect(physical.loop).toBe(true);
        expect(voice.state).toBe('playing'); expect(checkpoint.capture()).toEqual(data);
        expect(library.play).toHaveBeenCalledTimes(plays); expect(library.remove).toHaveBeenCalledTimes(removes);
        expect(isPreparedStoryAudioCurrent(prepared, audio)).toBe(true);
        expect(await prepared.apply(() => true)).toBe('applied');
        expect(checkpoint.capture()).toEqual(data);
        await expect(voice.finished).resolves.toEqual({ reason: 'stopped' });
    });

    it('admits new work after retirement and preserves it against stale completions', async () => {
        const { audio } = fixture(); delayLoads();
        const old = audio.playBgm('/old.wav', true);
        const scope = capturePresentationRestoreOwners([audio]); retirePresentationRestoreOwners(scope);
        library.add.mockImplementation(add);
        await audio.playBgm('/new.wav', true);
        const current = library.play.mock.results.at(-1)!.value as MockMediaInstance;
        completeLoads(); await old;
        expect(audio.currentBgmUrl).toBe('/new.wav');
        expect(current.listeners('stop').length).toBeGreaterThan(0);
        expect(library.play).toHaveBeenCalledTimes(1);
    });

    it('invalidates capture on new admission or changed builtin bindings without invoking an override', () => {
        const { audio, bgm, sfx } = fixture();
        const scope = capturePresentationRestoreOwners([audio, bgm, sfx]);
        const override = vi.fn(); bgm.reset = override;
        expect(isPresentationRestoreCurrent(scope)).toBe(false);
        expect(override).not.toHaveBeenCalled();
        expect(() => capturePresentationRestoreOwners([bgm])).toThrow('ownership changed');
    });
    it.each(['bgm', 'sfx'] as const)('does not parse a retired managed %s descriptor after an await', async kind => {
        const { assets, audio, bgm, sfx } = fixture();
        let finish!: (value: unknown) => void;
        assets.load = <T>() => new Promise<T>(resolve => { finish = resolve as (value: unknown) => void; });
        const pending = kind === 'bgm' ? bgm.execute({ action: 'play', assetUrl: '/sheet.json:hit', type: 'bgm' }) : sfx.execute({ assetUrl: '/sheet.json:hit', type: 'sfx' });
        const scope = capturePresentationRestoreOwners([audio, bgm, sfx]);
        retirePresentationRestoreOwners(scope);
        const read = vi.fn(() => '/clip.wav');
        finish({ cues: { hit: { start: 0 } }, get source() { return read(); } });
        await pending;
        expect(read).not.toHaveBeenCalled(); expect(library.play).not.toHaveBeenCalled();
    });

    it('refuses stale capsule cleanup after a new post-retirement admission without stopping new or foreign audio', async () => {
        const { assets, audio, bgm, sfx } = fixture();
        await bgm.execute({ action: 'play', assetUrl: '/shared.wav', type: 'bgm' });
        const checkpoint = getBuiltinStoryAudioCheckpoint(audio, { bgm, sfx })!;
        const prepared = await checkpoint.prepare(checkpoint.capture(), { assets, owns: () => true, signal: new AbortController().signal });
        const scope = capturePresentationRestoreOwners([audio, bgm, sfx]); retirePresentationRestoreOwners(scope);
        await sfx.execute({ assetUrl: '/shared.wav', type: 'sfx' });
        const current = library.play.mock.results.at(-1)!.value as MockMediaInstance;
        const foreign = new AudioManager(); managers.add(foreign);
        await foreign.playSfx('/shared.wav');
        const foreignFrame = library.play.mock.results.at(-1)!.value as MockMediaInstance;
        expect(await prepared.apply(() => true)).toBe('stale');
        expect(current.listeners('stop').length).toBeGreaterThan(0);
        expect(foreignFrame.listeners('stop').length).toBeGreaterThan(0);
        prepared.dispose();
    });

    it('admits a new voice after retirement while a retired decode completes late', async () => {
        const { audio } = fixture(); delayLoads();
        const old = audio.playVoiceLine('/old.wav');
        const scope = capturePresentationRestoreOwners([audio]); retirePresentationRestoreOwners(scope);
        library.add.mockImplementation(add);
        const current = audio.playVoiceLine('/new.wav'); await flush();
        expect(current.state).toBe('playing');
        completeLoads(); await expect(old.finished).resolves.toEqual({ reason: 'stopped' });
        expect(current.state).toBe('playing'); expect(library.play).toHaveBeenCalledTimes(1);
    });

    it('never adopts an unobserved pooled successor from a late voice Promise result', async () => {
        const { audio } = fixture();
        let resolve!: (instance: MockMediaInstance) => void;
        const backend = new Promise<MockMediaInstance>(finish => { resolve = finish; });
        library.play.mockReturnValueOnce(backend as unknown as MockMediaInstance);
        const old = audio.playVoiceLine('/old.wav'); await flush();
        const scope = capturePresentationRestoreOwners([audio]); retirePresentationRestoreOwners(scope);
        const other = new AudioManager(); managers.add(other);
        await other.playSfx('/new.wav');
        const successor = library.play.mock.results.at(-1)!.value as MockMediaInstance;
        const before = successor.listeners('stop').length;
        resolve(successor);
        await expect(old.finished).resolves.toEqual({ reason: 'stopped' });
        expect(successor.listeners('stop')).toHaveLength(before);
        expect(successor.volume).toBe(1); expect(successor.paused).toBe(false);
    });

    it('reports a retired loading voice as stopped when its late decode fails', async () => {
        const { audio } = fixture();
        let fail!: () => void;
        library.add.mockImplementationOnce((alias, options) => {
            const resource = add(alias, { ...options, loaded: undefined }); resource.isLoaded = false;
            fail = () => options.loaded?.(new Error('late decode failure'));
            return resource;
        });
        const voice = audio.playVoiceLine('/old.wav');
        const scope = capturePresentationRestoreOwners([audio]); retirePresentationRestoreOwners(scope);
        fail();
        await expect(voice.finished).resolves.toEqual({ reason: 'stopped' });
        expect(voice.state).toBe('stopped'); expect(library.play).not.toHaveBeenCalled();
    });

});
