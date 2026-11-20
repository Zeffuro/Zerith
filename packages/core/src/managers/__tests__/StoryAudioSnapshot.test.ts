import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@pixi/sound', async () => {
    const { createPixiSoundMock } = await import('../../test-utils/pixiSoundMock');
    return { sound: createPixiSoundMock() };
});
import { sound } from '@pixi/sound';

import type { createPixiSoundMock } from '../../test-utils/pixiSoundMock';
import type { MockMediaInstance } from '../../test-utils/pixiSoundMock';
import type { SaveState } from '../SaveManager';

import { BgmHandler } from '../../handlers/BgmHandler';
import { SfxHandler } from '../../handlers/SfxHandler';
import { createAssetManagerMock, createEventBusMock, createLoggerMock, createStateManagerMock } from '../../test-utils/audioHarness';
import { getBuiltinStoryAudioCheckpoint, isPreparedStoryAudioCurrent } from '../audio/StoryAudioCheckpoint';
import { AudioManager } from '../AudioManager';

const sheet = () => ({ cues: { music: { duration: 8, loop: true, start: 2, volume: 0.5 }, rain: { loop: true, start: 12, volume: 0.25 } }, source: 'clips.ogg' });
function fixture() {
    const descriptor = sheet();
    const assets = createAssetManagerMock({ load: <T>() => Promise.resolve(descriptor as T), resolve: url => Promise.resolve(`blob:owned/${url}`) });
    const audio = new AudioManager({ bgmVolume: 0.5, sfxVolume: 0.4 });
    const state = createStateManagerMock();
    const events = createEventBusMock();
    const bgm = new BgmHandler(assets, audio, createLoggerMock(), state, events);
    const sfx = new SfxHandler(assets, audio, createLoggerMock());
    const checkpoint = getBuiltinStoryAudioCheckpoint(audio, { bgm, sfx })!;
    expect(checkpoint).toBeDefined();
    return { assets, audio, bgm, checkpoint, descriptor, events, sfx, state };
}
const library = sound as unknown as ReturnType<typeof createPixiSoundMock>;
const instances = (): MockMediaInstance[] => library.play.mock.results.map(result => result.value as MockMediaInstance);
beforeEach(() => { library.play.mockClear(); sound.removeAll(); });

describe('portable story audio checkpoint', () => {
    it('restarts paused nonlooping BGM and looping SFX cues with authored refs and current preferences', async () => {
        const { assets, audio, bgm, checkpoint, sfx, state } = fixture();
        await bgm.execute({ action: 'play', assetUrl: '/audio/sheet.json:music', loop: false, type: 'bgm', volume: 0.4 });
        await sfx.execute({ assetUrl: '/audio/sheet.json:rain', type: 'sfx', volume: 0.8 });
        await bgm.execute({ action: 'pause', type: 'bgm' });
        const data = checkpoint.capture()!;
        expect(data).toEqual({
            bgm: { cueGain: 0.5, duration: 8, gain: 0.4, loop: false, paused: true, source: { cue: 'music', kind: 'cue', sheet: '/audio/sheet.json', source: '/audio/clips.ogg' }, start: 2 },
            sfx: [{ cueGain: 0.25, gain: 0.8, loop: true, paused: false, source: { cue: 'rain', kind: 'cue', sheet: '/audio/sheet.json', source: '/audio/clips.ogg' }, start: 12 }], version: 1,
        });
        expect(JSON.stringify(data)).not.toContain('blob:');
        const previous = [...instances()];
        audio.setVolume('bgm', 0.2); audio.setVolume('sfx', 0.3);
        const prepared = await checkpoint.prepare(data, { assets, owns: () => true, signal: new AbortController().signal });
        expect(previous.every(instance => instance.listeners('stop').length > 0)).toBe(true);
        expect(prepared.isCurrent()).toBe(true);
        expect(await prepared.apply(() => true)).toBe('applied');
        const calls = library.play.mock.calls.slice(-2);
        expect(calls[0][1]).toMatchObject({ end: 10, loop: false, start: 2, volume: 0.4 * 0.5 * 0.2 });
        expect(calls[1][1]).toMatchObject({ loop: true, start: 12, volume: 0.8 * 0.25 * 0.3 });
        expect(calls[1][1]).not.toHaveProperty('end');
        expect(instances().at(-2)!.paused).toBe(true);
        expect(checkpoint.capture()).toEqual(data);
        expect(state.system.bgm).toBe('/audio/sheet.json:music');
        bgm.reset(); sfx.reset();
        expect(checkpoint.capture()).toEqual({ sfx: [], version: 1 });
        audio.destroy();
    });

    it('leaves current playback untouched on changed cues, missing assets, and stale preparation', async () => {
        const { assets, audio, bgm, checkpoint, descriptor } = fixture();
        await bgm.execute({ action: 'play', assetUrl: '/audio/sheet.json:music', type: 'bgm' });
        const data = checkpoint.capture()!;
        const original = instances()[0];
        descriptor.cues.music.start++;
        await expect(checkpoint.prepare(data, { assets, owns: () => true, signal: new AbortController().signal })).rejects.toThrow('cue changed');
        expect(original.listeners('stop').length).toBeGreaterThan(0);
        descriptor.cues.music.start--;
        const missing = createAssetManagerMock({ resolve: () => Promise.reject(new Error('missing')) });
        await expect(checkpoint.prepare({ bgm: { gain: 1, loop: true, paused: false, source: { kind: 'url', url: '/missing.ogg' }, start: 0 }, sfx: [], version: 1 }, { assets: missing, owns: () => true, signal: new AbortController().signal })).rejects.toThrow('missing');
        expect(original.listeners('stop').length).toBeGreaterThan(0);
        const prepared = await checkpoint.prepare(data, { assets, owns: () => true, signal: new AbortController().signal });
        await bgm.execute({ action: 'pause', type: 'bgm' });
        expect(prepared.isCurrent()).toBe(false);
        expect(await prepared.apply(() => true)).toBe('stale');
        expect(original.listeners('stop').length).toBeGreaterThan(0);
        prepared.dispose(); audio.destroy();
    });
    it('refuses custom managers, subclasses, and reset overrides', () => {
        const { audio, bgm, sfx } = fixture();
        expect(getBuiltinStoryAudioCheckpoint({}, { bgm, sfx })).toBeUndefined();
        class CustomAudio extends AudioManager {}
        const custom = new CustomAudio();
        const customBgm = new BgmHandler(createAssetManagerMock(), custom, createLoggerMock(), createStateManagerMock(), createEventBusMock());
        const customSfx = new SfxHandler(createAssetManagerMock(), custom, createLoggerMock());
        expect(getBuiltinStoryAudioCheckpoint(custom, { bgm: customBgm, sfx: customSfx })).toBeUndefined();
        bgm.reset = vi.fn();
        expect(getBuiltinStoryAudioCheckpoint(audio, { bgm, sfx })).toBeUndefined();
        custom.destroy(); audio.destroy();
    });

    it('refuses pending handler resolution and unverified persistent manager playback', async () => {
        const { assets, audio, bgm, checkpoint } = fixture();
        let resolve!: (url: string) => void;
        assets.resolve = () => new Promise<string>(finish => { resolve = finish; });
        const pending = bgm.execute({ action: 'play', assetUrl: '/track.ogg', type: 'bgm' });
        expect(checkpoint.capture()).toBeUndefined();
        resolve('/track.ogg'); await pending;
        expect(checkpoint.capture()?.bgm?.source).toEqual({ kind: 'url', url: '/track.ogg' });
        await audio.playBgm('/direct-resolved.ogg', true);
        expect(checkpoint.capture()).toBeUndefined();
        audio.destroy();
    });

    it('excludes one-shots and naturally ended or silently pooled persistent instances', async () => {
        const { audio, checkpoint, sfx } = fixture();
        await sfx.execute({ assetUrl: '/hit.wav', type: 'sfx' });
        await audio.playVoice('/blip.wav');
        expect(checkpoint.capture()).toEqual({ sfx: [], version: 1 });
        await sfx.execute({ assetUrl: '/audio/sheet.json:rain', type: 'sfx' });
        const alias = library.play.mock.calls.at(-1)![0];
        const looping = instances().at(-1)!;
        expect(checkpoint.capture()?.sfx).toHaveLength(1);
        const replacement = library.play(alias, { singleInstance: true });
        expect(replacement).toBe(looping);
        expect(checkpoint.capture()).toEqual({ sfx: [], version: 1 });
        sfx.reset(); expect(replacement.listeners('stop').length).toBeGreaterThan(0);
        audio.destroy();
    });

    it('consumes only once and stops only restored frames on owner loss during backend settlement', async () => {
        const { assets, audio, bgm, checkpoint } = fixture();
        await bgm.execute({ action: 'play', assetUrl: '/old.ogg', type: 'bgm' });
        const prepared = await checkpoint.prepare(checkpoint.capture(), { assets, owns: () => true, signal: new AbortController().signal });
        let owns = true;
        const pending = prepared.apply(() => owns);
        owns = false;
        expect(await pending).toBe('stale');
        expect(checkpoint.capture()).toEqual({ sfx: [], version: 1 });
        expect(await prepared.apply(() => true)).toBe('stale');
        audio.destroy();
    });

    it('preserves a reentrant new handler action and refuses the prepared restart', async () => {
        const { assets, audio, bgm, checkpoint, state } = fixture();
        await bgm.execute({ action: 'play', assetUrl: '/old.ogg', type: 'bgm' });
        const old = instances().at(-1)!;
        const prepared = await checkpoint.prepare(checkpoint.capture(), { assets, owns: () => true, signal: new AbortController().signal });
        let next: Promise<void> | undefined;
        old.once('stop', () => { next = bgm.execute({ action: 'play', assetUrl: '/new.ogg', type: 'bgm' }); });
        expect(await prepared.apply(() => true)).toBe('stale');
        await next;
        expect(state.system.bgm).toBe('/new.ogg');
        expect(checkpoint.capture()?.bgm?.source).toEqual({ kind: 'url', url: '/new.ogg' });
        expect(instances().at(-1)!.listeners('stop').length).toBeGreaterThan(0);
        audio.destroy();
    });

    it('does not stop a reentrant direct request admitted during stopAll', async () => {
        const { audio } = fixture();
        await audio.playSfx('/shared.ogg', 1, { loop: true });
        const old = instances().at(-1)!;
        let next: Promise<void> | undefined;
        old.once('stop', () => { next = audio.playSfx('/shared.ogg', 1, { loop: true }); });
        audio.stopAll(); await next;
        expect(instances().at(-1)!.listeners('stop').length).toBeGreaterThan(0);
        audio.destroy();
    });

    it('suppresses only its exact builtin BGM notification and restores ordinary replay afterward', async () => {
        const { assets, audio, bgm, checkpoint, events, state } = fixture();
        await bgm.execute({ action: 'play', assetUrl: '/old.ogg', type: 'bgm' });
        const prepared = await checkpoint.prepare(checkpoint.capture(), { assets, owns: () => true, signal: new AbortController().signal });
        expect(await prepared.apply(() => true)).toBe('applied');
        const first = { system: { bgm: '/ignored.ogg' } } as unknown as SaveState;
        const second = { system: { bgm: '/nested.ogg' } } as unknown as SaveState;
        prepared.notify(first, () => {
            events.emit('state:loaded', first);
            events.emit('state:loaded', second);
        });
        await vi.waitFor(() => expect(state.system.bgm).toBe('/nested.ogg'));
        events.emit('state:loaded', first);
        await vi.waitFor(() => expect(state.system.bgm).toBe('/ignored.ogg'));
        audio.destroy();
    });

    it('applies current master/mute/channel preferences even when they change after preparation', async () => {
        const { assets, audio, bgm, checkpoint } = fixture();
        await bgm.execute({ action: 'play', assetUrl: '/music.ogg', type: 'bgm', volume: 0.8 });
        const data = checkpoint.capture();
        const prepared = await checkpoint.prepare(data, { assets, owns: () => true, signal: new AbortController().signal });
        audio.masterVolume = 0.3; audio.muted = true; audio.bgmVolume = 0.25;
        expect(prepared.isCurrent()).toBe(true);
        expect(await prepared.apply(() => true)).toBe('applied');
        const alias = library.play.mock.calls.at(-1)![0];
        expect(library['find'](alias)?.volume).toBe(0);
        expect(instances().at(-1)!.volume).toBe(0.2);
        expect(checkpoint.capture()).toEqual(data);
        audio.destroy();
    });

    it('cancels pending decode without stopping old playback or leaking a late prepared alias', async () => {
        const { assets, audio, bgm, checkpoint } = fixture();
        await bgm.execute({ action: 'play', assetUrl: '/old.ogg', type: 'bgm' });
        const old = instances().at(-1)!;
        let finish!: () => void;
        let alias = '';
        const add = library.add.getMockImplementation()!;
        library.add.mockImplementationOnce((name, options) => {
            alias = name;
            const resource = add(name, { ...options, loaded: undefined });
            resource.isLoaded = false;
            finish = () => { resource.isLoaded = true; options.loaded?.(); };
            return resource;
        });
        const controller = new AbortController();
        const pending = checkpoint.prepare(checkpoint.capture(), { assets, owns: () => true, signal: controller.signal });
        const rejected = expect(pending).rejects.toThrow('cancelled');
        await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
        controller.abort(); await rejected;
        expect(old.listeners('stop').length).toBeGreaterThan(0);
        finish();
        expect(library.exists(alias)).toBe(false);
        audio.destroy();
    });

    it('retires all staged aliases on manager destroy while decode is pending', async () => {
        const { assets, audio, checkpoint } = fixture();
        let finish!: () => void;
        let alias = '';
        const add = library.add.getMockImplementation()!;
        library.add.mockImplementationOnce((name, options) => {
            alias = name;
            const resource = add(name, { ...options, loaded: undefined });
            resource.isLoaded = false;
            finish = () => options.loaded?.();
            return resource;
        });
        const data = { bgm: { gain: 1, loop: true, paused: false, source: { kind: 'url', url: '/music.ogg' }, start: 0 }, sfx: [], version: 1 };
        const pending = checkpoint.prepare(data, { assets, owns: () => true, signal: new AbortController().signal });
        const rejected = expect(pending).rejects.toThrow('cancelled');
        await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
        audio.destroy(); await rejected; finish();
        expect(library.exists(alias)).toBe(false);
        expect(library.play).not.toHaveBeenCalled();
    });

    it('rejects changed or accessor-installed descriptors at the final pure proof', async () => {
        const { assets, audio, bgm, checkpoint, descriptor } = fixture();
        await bgm.execute({ action: 'play', assetUrl: '/audio/sheet.json:music', type: 'bgm' });
        const prepared = await checkpoint.prepare(checkpoint.capture(), { assets, owns: () => true, signal: new AbortController().signal });
        let reads = 0;
        Object.defineProperty(descriptor, 'source', { enumerable: true, get: () => { reads++; return 'clips.ogg'; } });
        expect(prepared.isCurrent()).toBe(false);
        expect(reads).toBe(0);
        expect(await prepared.apply(() => true)).toBe('stale');
        prepared.dispose(); audio.destroy();
    });

    it('leaves a foreign alias replacement untouched when a prepared source loses ownership', async () => {
        const { assets, audio, bgm, checkpoint } = fixture();
        await bgm.execute({ action: 'play', assetUrl: '/old.ogg', type: 'bgm' });
        const prepared = await checkpoint.prepare(checkpoint.capture(), { assets, owns: () => true, signal: new AbortController().signal });
        const alias = library.add.mock.calls.at(-1)![0];
        library.remove(alias);
        const foreign = library.add(alias, { url: 'foreign.ogg' });
        expect(prepared.isCurrent()).toBe(false);
        expect(await prepared.apply(() => true)).toBe('stale');
        prepared.dispose();
        expect(library['find'](alias)).toBe(foreign);
        expect(foreign.destroy).not.toHaveBeenCalled();
        audio.destroy();
    });

    it('keeps another engine and its exact-save notification independent', async () => {
        const first = fixture();
        const other = fixture();
        await first.bgm.execute({ action: 'play', assetUrl: '/shared.ogg', type: 'bgm' });
        await other.bgm.execute({ action: 'play', assetUrl: '/shared.ogg', type: 'bgm' });
        const foreign = instances().at(-1)!;
        const prepared = await first.checkpoint.prepare(first.checkpoint.capture(), { assets: first.assets, owns: () => true, signal: new AbortController().signal });
        expect(await prepared.apply(() => true)).toBe('applied');
        expect(foreign.listeners('stop').length).toBeGreaterThan(0);
        const save = { system: { bgm: '/other-next.ogg' } } as unknown as SaveState;
        prepared.notify(save, () => { first.events.emit('state:loaded', save); other.events.emit('state:loaded', save); });
        await vi.waitFor(() => expect(other.state.system.bgm).toBe('/other-next.ogg'));
        expect(first.state.system.bgm).toBe('/shared.ogg');
        first.audio.destroy(); other.audio.destroy();
    });

    it('reports a backend failure after adoption without pretending model rollback', async () => {
        const { assets, audio, bgm, checkpoint } = fixture();
        await bgm.execute({ action: 'play', assetUrl: '/old.ogg', type: 'bgm' });
        const prepared = await checkpoint.prepare(checkpoint.capture(), { assets, owns: () => true, signal: new AbortController().signal });
        library.play.mockImplementationOnce(() => { throw new Error('backend'); });
        expect(await prepared.apply(() => true)).toBe('presentation-failed');
        expect(checkpoint.capture()).toEqual({ sfx: [], version: 1 });
        audio.destroy();
    });

    it('preserves foreign frames sharing the old cached sound during restore and exact stopAll', async () => {
        const { assets, audio, bgm, checkpoint } = fixture();
        await bgm.execute({ action: 'play', assetUrl: '/shared.ogg', type: 'bgm' });
        const alias = library.play.mock.calls.at(-1)![0];
        const foreign = library.play(alias, { loop: true });
        const oldSound = library['find'](alias)!;
        const prepared = await checkpoint.prepare(checkpoint.capture(), { assets, owns: () => true, signal: new AbortController().signal });
        expect(await prepared.apply(() => true)).toBe('applied');
        expect(oldSound.instances).toContain(foreign);
        expect(oldSound.destroy).not.toHaveBeenCalled();
        audio.stopAll();
        expect(oldSound.instances).toContain(foreign);
        expect(oldSound.destroy).not.toHaveBeenCalled();
        audio.destroy();
    });

    it('captures effective backend loop state and prunes naturally ended restored resources', async () => {
        const { assets, audio, bgm, checkpoint, sfx } = fixture();
        await bgm.execute({ action: 'play', assetUrl: '/music.ogg', loop: false, type: 'bgm' });
        await sfx.execute({ assetUrl: '/audio/sheet.json:rain', type: 'sfx' });
        instances().at(-1)!.loop = false;
        const data = checkpoint.capture()!;
        expect(data.sfx).toEqual([]);
        const prepared = await checkpoint.prepare(data, { assets, owns: () => true, signal: new AbortController().signal });
        expect(await prepared.apply(() => true)).toBe('applied');
        const alias = library.play.mock.calls.at(-1)![0];
        instances().at(-1)!.emit('end');
        await Promise.resolve();
        expect(checkpoint.capture()).toEqual({ sfx: [], version: 1 });
        expect(library.exists(alias)).toBe(false);
        audio.destroy();
    });

    it('checks a native prepared proof without calling owner callbacks and catches a new pending audio admission', async () => {
        const { assets, audio, checkpoint } = fixture();
        const owns = vi.fn(() => true);
        const options = { assets, owns, signal: new AbortController().signal };
        const prepared = await checkpoint.prepare({ sfx: [], version: 1 }, options);
        owns.mockClear();
        expect(isPreparedStoryAudioCurrent(prepared)).toBe(true);
        expect(prepared.isCurrent()).toBe(true);
        expect(isPreparedStoryAudioCurrent(prepared, audio)).toBe(true);
        expect(isPreparedStoryAudioCurrent(prepared, new AudioManager())).toBe(false);
        expect(owns).not.toHaveBeenCalled();
        Object.defineProperty(options, 'signal', { get: () => { throw new Error('caller getter'); } });
        expect(isPreparedStoryAudioCurrent(prepared)).toBe(true);
        const pending = audio.playSfx('/new-request.wav');
        expect(isPreparedStoryAudioCurrent(prepared)).toBe(false);
        expect(owns).not.toHaveBeenCalled();
        await pending;
        prepared.dispose(); audio.destroy();
    });

    it('refuses forged, consumed and disposed capsule proofs and stale notifications', async () => {
        const { assets, audio, checkpoint } = fixture();
        const forged = { get isCurrent() { throw new Error('forged callback'); } };
        expect(isPreparedStoryAudioCurrent(forged)).toBe(false);
        const prepared = await checkpoint.prepare({ sfx: [], version: 1 }, { assets, owns: () => true, signal: new AbortController().signal });
        const emit = vi.fn();
        expect(prepared.notify({}, emit)).toBe(false);
        const pending = prepared.apply(() => true);
        expect(isPreparedStoryAudioCurrent(prepared)).toBe(false);
        expect(await pending).toBe('applied');
        expect(prepared.notify({}, emit)).toBe(true);
        expect(emit).toHaveBeenCalledTimes(1);
        const disposed = await checkpoint.prepare({ sfx: [], version: 1 }, { assets, owns: () => true, signal: new AbortController().signal });
        disposed.dispose();
        expect(isPreparedStoryAudioCurrent(disposed)).toBe(false);
        audio.destroy();
        expect(prepared.notify({}, emit)).toBe(false);
        expect(emit).toHaveBeenCalledTimes(1);
    });

    it('prepares and restores the full 64-playback limit and releases its owned resources on reset', async () => {
        const { assets, audio, checkpoint, sfx } = fixture();
        const data = { sfx: Array.from({ length: 64 }, (_value, index) => ({ gain: 0.2, loop: true, paused: index % 2 === 0, source: { kind: 'url', url: `/loop-${index}.ogg` }, start: 0 })), version: 1 };
        const prepared = await checkpoint.prepare(data, { assets, owns: () => true, signal: new AbortController().signal });
        expect(isPreparedStoryAudioCurrent(prepared)).toBe(true);
        expect(await prepared.apply(() => true)).toBe('applied');
        expect(checkpoint.capture()).toEqual(data);
        const aliases = library.play.mock.calls.map(call => call[0]);
        sfx.reset(); await Promise.resolve();
        expect(checkpoint.capture()).toEqual({ sfx: [], version: 1 });
        expect(aliases.every(alias => !library.exists(alias))).toBe(true);
        audio.destroy();
    });

    it('rejects cue bounds outside freshly decoded audio before touching active playback', async () => {
        const { assets, audio, bgm, checkpoint } = fixture();
        await bgm.execute({ action: 'play', assetUrl: '/audio/sheet.json:music', type: 'bgm' });
        const old = instances().at(-1)!;
        const add = library.add.getMockImplementation()!;
        library.add.mockImplementationOnce((alias, options) => {
            const resource = add(alias, options);
            Object.defineProperty(resource, 'duration', { value: 5 });
            return resource;
        });
        await expect(checkpoint.prepare(checkpoint.capture(), { assets, owns: () => true, signal: new AbortController().signal })).rejects.toThrow('decoded source');
        expect(old.listeners('stop').length).toBeGreaterThan(0);
        audio.destroy();
    });

    it('rejects owner loss during source resolution before staging or cleanup', async () => {
        const { assets, audio, bgm, checkpoint } = fixture();
        await bgm.execute({ action: 'play', assetUrl: '/music.ogg', type: 'bgm' });
        const old = instances().at(-1)!;
        let finish!: (url: string) => void;
        assets.resolve = () => new Promise<string>(resolve => { finish = resolve; });
        let owns = true;
        const pending = checkpoint.prepare(checkpoint.capture(), { assets, owns: () => owns, signal: new AbortController().signal });
        await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
        owns = false; finish('/resolved.ogg');
        await expect(pending).rejects.toThrow('expired');
        expect(old.listeners('stop').length).toBeGreaterThan(0);
        audio.destroy();
    });

    it('preserves direct audio admitted reentrantly by a backend start callback', async () => {
        const { assets, audio, bgm, checkpoint } = fixture();
        await bgm.execute({ action: 'play', assetUrl: '/old.ogg', type: 'bgm' });
        const prepared = await checkpoint.prepare(checkpoint.capture(), { assets, owns: () => true, signal: new AbortController().signal });
        const play = library.play.getMockImplementation()!;
        let next: Promise<void> | undefined;
        library.play.mockImplementationOnce((alias, options) => {
            const frame = play(alias, options);
            next = audio.playSfx('/new-direct.wav');
            return frame;
        });
        expect(await prepared.apply(() => true)).toBe('stale');
        await next;
        expect(instances().at(-1)!.listeners('stop').length).toBeGreaterThan(0);
        audio.destroy();
    });

    it('never invokes inherited toJSON hooks during its native final proof', async () => {
        const { assets, audio, bgm, checkpoint } = fixture();
        await bgm.execute({ action: 'play', assetUrl: '/audio/sheet.json:music', type: 'bgm' });
        const prepared = await checkpoint.prepare(checkpoint.capture(), { assets, owns: () => true, signal: new AbortController().signal });
        const original = Object.getOwnPropertyDescriptor(Object.prototype, 'toJSON');
        let calls = 0;
        let current: boolean;
        Object.defineProperty(Object.prototype, 'toJSON', { configurable: true, value: () => { calls++; return {}; } });
        try { current = isPreparedStoryAudioCurrent(prepared); }
        finally { if (original) Object.defineProperty(Object.prototype, 'toJSON', original); else Reflect.deleteProperty(Object.prototype, 'toJSON'); }
        expect(current).toBe(true);
        expect(calls).toBe(0);
        prepared.dispose(); audio.destroy();
    });

    it('cancels only an in-flight apply on disposal and keeps successfully committed playback alive', async () => {
        const { assets, audio, bgm, checkpoint } = fixture();
        await bgm.execute({ action: 'play', assetUrl: '/music.ogg', type: 'bgm' });
        const data = checkpoint.capture();
        const pendingLease = await checkpoint.prepare(data, { assets, owns: () => true, signal: new AbortController().signal });
        const pending = pendingLease.apply(() => true);
        pendingLease.dispose();
        expect(await pending).toBe('stale');
        expect(checkpoint.capture()).toEqual({ sfx: [], version: 1 });
        const committed = await checkpoint.prepare(data, { assets, owns: () => true, signal: new AbortController().signal });
        expect(await committed.apply(() => true)).toBe('applied');
        committed.dispose();
        expect(checkpoint.capture()).toEqual(data);
        expect(committed.notify({}, vi.fn())).toBe(false);
        audio.destroy();
    });

});
