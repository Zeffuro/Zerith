import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@pixi/sound', async () => { const { createPixiSoundMock } = await import('../../test-utils/pixiSoundMock'); return { sound: createPixiSoundMock() }; });

import { sound } from '@pixi/sound';

import { BgmHandler } from '../../handlers/BgmHandler';
import { SfxHandler } from '../../handlers/SfxHandler';
import { readAudioInventory } from '../../runtime/audioInventory';
import { runGeneratedCommand } from '../../runtime/commandProvenance';
import { createAssetManagerMock, createEventBusMock, createLoggerMock, createStateManagerMock } from '../../test-utils/audioHarness';
import { createFlowManagerHarness } from '../../test-utils/flowManagerHarness';
import { createPixiSoundMock, type MockMediaInstance } from '../../test-utils/pixiSoundMock';
import { AudioManager } from '../AudioManager';

const library = sound as unknown as ReturnType<typeof createPixiSoundMock>;
const add = library.add.getMockImplementation()!;
const play = library.play.getMockImplementation()!;
const managers = new Set<AudioManager>();
const manager = () => { const audio = new AudioManager(); managers.add(audio); return audio; };
const alias = (url: string) => library.add.mock.calls.findLast(([, options]) => options.url === url)![0];
const latest = (): MockMediaInstance => library.play.mock.results.at(-1)!.value as MockMediaInstance;
const frames = (url: string) => library['find'](alias(url))!.instances as MockMediaInstance[];
function bgm(audio: AudioManager) { return new BgmHandler(createAssetManagerMock(), audio, createLoggerMock(), createStateManagerMock(), createEventBusMock()); }
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }
function delayedLoads() {
    const finishes = new Map<string, () => void>();
    library.add.mockImplementation((key, options) => {
        const resource = add(key, { ...options, loaded: undefined });
        resource.isLoaded = false;
        finishes.set(options.url, () => { resource.isLoaded = true; options.loaded?.(); });
        return resource;
    });
    return (url: string) => finishes.get(url)!();
}
async function flush() { for (let index = 0; index < 20; index++) await Promise.resolve(); }
function sfx(audio: AudioManager) { return new SfxHandler(createAssetManagerMock(), audio, createLoggerMock()); }

beforeEach(() => { vi.restoreAllMocks(); vi.clearAllMocks(); library.removeAll(); library.useLegacy = true; library.add.mockImplementation(add); library.play.mockImplementation(play); });
afterEach(() => { for (const audio of managers) audio.destroy(); managers.clear(); vi.restoreAllMocks(); });

describe('owned story playback with the real AudioManager', () => {
    it('observes pending and overlapping effects without adopting foreign or retired instances', async () => {
        const audio = manager(), finish = delayedLoads(), other = manager();
        const controller = new AbortController();
        const effect = audio.playSfx('resolved.wav', 0.4, { signal: controller.signal, source: { kind: 'url', url: '/effect.wav' } });
        expect(readAudioInventory(audio)?.rows).toEqual([
            { channel: 'sfx', loop: false, source: { kind: 'url', url: '/effect.wav' }, state: 'loading' },
        ]);
        expect(library.play).not.toHaveBeenCalled();
        finish('resolved.wav');
        await effect;
        const owned = latest();
        await audio.playSfx('resolved.wav', 0.7, { loop: true });
        const retained = latest();
        const independent = other.playSfx('resolved.wav');
        finish('resolved.wav');
        await independent;
        const foreign = latest();
        expect(readAudioInventory(audio)?.rows).toMatchObject([
            { channel: 'sfx', loop: false, state: 'playing' },
            { channel: 'sfx', loop: true, state: 'playing' },
        ]);
        controller.abort();
        expect(readAudioInventory(audio)?.rows).toMatchObject([{ channel: 'sfx', loop: true, state: 'playing' }]);
        expect(owned).not.toBe(retained);
        expect(frames('resolved.wav')).toContain(foreign);
        audio.destroy();
        expect(readAudioInventory(audio)).toBeUndefined();
        expect(readAudioInventory(other)?.rows).toHaveLength(1);
    });

    it('bounds observations and excludes typing blips and arbitrary audio managers', async () => {
        const audio = manager(), finish = delayedLoads();
        const blip = audio.playVoice('typing.wav');
        expect(readAudioInventory(audio)?.rows).toEqual([]);
        finish('typing.wav');
        await blip;
        const sfx = Array.from({ length: 66 }, () => audio.playSfx('pending.wav'));
        expect(readAudioInventory(audio)).toMatchObject({ truncated: true });
        expect(readAudioInventory(audio)?.rows).toHaveLength(64);
        const unowned = Object.defineProperty({}, 'inspect', { get: () => { throw new Error('Foreign getter'); } });
        expect(readAudioInventory(unowned)).toBeUndefined();
        audio.stopAll();
        await Promise.all(sfx);
        expect(readAudioInventory(audio)).toEqual({ rows: [], truncated: false });
    });

    it('stops a handler BGM during the manager cached-preload await even when no current URL exists', async () => {
        const audio = manager(), handler = bgm(audio);
        await audio.preloadAudio('bgm.ogg');
        const pending = handler.execute({ action: 'play', assetUrl: 'bgm.ogg', type: 'bgm' });
        await Promise.resolve(); await handler.execute({ action: 'stop', type: 'bgm' }); await pending;
        expect(library.play).not.toHaveBeenCalled(); expect(audio.currentBgmUrl).toBeUndefined(); handler.destroy();
    });

    it.each(['reset', 'destroy'] as const)('retires pending handler SFX on %s without cancelling another engine', async boundary => {
        const audio = manager(), handler = sfx(audio), other = manager();
        const pending = handler.execute({ assetUrl: 'sfx.wav', type: 'sfx' });
        await Promise.resolve(); handler[boundary](); await pending;
        expect(library.play).not.toHaveBeenCalled();
        await other.playSfx('sfx.wav'); expect(library.play).toHaveBeenCalledOnce(); handler.destroy();
    });

    it('admits only the newest direct BGM request while an older preload finishes later', async () => {
        const audio = manager(), finish = delayedLoads();
        const old = audio.playBgm('old.ogg', true);
        const fresh = audio.playBgm('fresh.ogg', false, 0.4);
        await old; finish('fresh.ogg'); await fresh; finish('old.ogg'); await flush();
        expect(audio.currentBgmUrl).toBe('fresh.ogg'); expect(library.play).toHaveBeenCalledOnce();
        expect(frames('fresh.ogg')[0].loop).toBe(false); expect(frames('fresh.ogg')[0].volume).toBe(0.4);
    });

    it('cancels one shared-preload SFX request promptly and preserves its peer', async () => {
        const audio = manager(), cancelled = new AbortController(), finish = delayedLoads();
        const first = audio.playSfx('shared.wav', 0.4, { signal: cancelled.signal });
        const second = audio.playSfx('shared.wav', 0.7);
        cancelled.abort(); await first;
        expect(library.play).not.toHaveBeenCalled(); finish('shared.wav'); await second;
        expect(library.play).toHaveBeenCalledOnce(); expect(frames('shared.wav')[0].volume).toBe(0.7);
    });

    it('cancels a generated cue awaiting the shared preload and preserves the ordinary SFX from the same handler', async () => {
        const audio = manager(), controller = new AbortController(), finish = delayedLoads();
        const { flow } = createFlowManagerHarness([]); flow.registerHandler(sfx(audio));
        const command = { assetUrl: 'shared.wav', type: 'sfx' as const };
        try {
            const cue = runGeneratedCommand(flow, command, undefined, 'dialogue-cue', controller.signal);
            const ordinary = flow.runCommand({ ...command, volume: 0.7 });
            await flush(); expect(library.add).toHaveBeenCalledOnce();
            controller.abort(); await cue;
            expect(library.play).not.toHaveBeenCalled();
            finish('shared.wav'); await ordinary;
            expect(library.play).toHaveBeenCalledOnce(); expect(frames('shared.wav')[0].volume).toBe(0.7);
        } finally { flow.destroy(); }
    });

    it('stops only a generated cue already playing when its parent retires', async () => {
        const audio = manager(), controller = new AbortController();
        const { flow } = createFlowManagerHarness([]); flow.registerHandler(sfx(audio));
        const command = { assetUrl: 'shared.wav', type: 'sfx' as const };
        try {
            await flow.runCommand(command); const ordinary = latest();
            await runGeneratedCommand(flow, command, undefined, 'dialogue-cue', controller.signal);
            expect(frames('shared.wav')).toHaveLength(2);
            controller.abort();
            expect(frames('shared.wav')).toEqual([ordinary]);
        } finally { flow.destroy(); }
    });

    it('keeps same-generation SFX overlap and cancels only that handler lifetime', async () => {
        const audio = manager(), handler = sfx(audio);
        await audio.playBgm('shared.wav', true);
        const music = latest();
        await audio.playSfx('shared.wav', 0.2);
        const independent = latest();
        await Promise.all([handler.execute({ assetUrl: 'shared.wav', type: 'sfx' }), handler.execute({ assetUrl: 'shared.wav', type: 'sfx' })]);
        expect(frames('shared.wav')).toHaveLength(4);
        handler.reset(); expect(frames('shared.wav')).toEqual([music, independent]);
        await handler.execute({ assetUrl: 'shared.wav', type: 'sfx' });
        expect(frames('shared.wav')).toHaveLength(3); handler.destroy();
        expect(frames('shared.wav')).toEqual([music, independent]);
    });

    it('applies BGM pause, volume and stop only to its instance when SFX uses the same source', async () => {
        const audio = manager();
        await audio.playSfx('shared.wav', 0.3, { loop: true }); const effect = latest();
        await audio.playBgm('shared.wav', true, 0.8); const music = latest();
        audio.pauseBgm(); expect(music.paused).toBe(true); expect(effect.paused).toBe(false);
        audio.setVolume('bgm', 0.5); expect(music.volume).toBe(0.4); expect(effect.volume).toBe(0.3);
        audio.resumeBgm(); expect(music.paused).toBe(false);
        audio.stopBgm(); expect(frames('shared.wav')).toEqual([effect]); expect(effect.loop).toBe(true);
        expect(library.stop).not.toHaveBeenCalled();
    });

    it('retires a naturally ended lease before its instance is pooled for another owner', async () => {
        const audio = manager(), controller = new AbortController(), other = manager();
        const remove = vi.spyOn(controller.signal, 'removeEventListener');
        await audio.playSfx('old.wav', 0.4, { signal: controller.signal }); const ended = latest();
        ended.emit('end'); expect(remove).toHaveBeenCalledOnce();
        await other.playSfx('other.wav', 0.9); const successor = latest();
        expect(successor).toBe(ended); const stop = vi.spyOn(successor, 'stop');
        controller.abort(); expect(stop).not.toHaveBeenCalled(); expect(frames('other.wav')).toContain(successor);
    });

    it('does not stop a silently destroyed instance reused by foreign playback on the same Sound', async () => {
        const audio = manager(), controller = new AbortController();
        const remove = vi.spyOn(controller.signal, 'removeEventListener');
        await audio.playSfx('same.wav', 0.3, { signal: controller.signal }); const old = latest();
        const foreign = library.play(alias('same.wav'), { loop: true, singleInstance: true, volume: 0.9 });
        expect(foreign).toBe(old); const stop = vi.spyOn(foreign, 'stop');
        expect(readAudioInventory(audio)?.rows).toEqual([]);
        expect(stop).not.toHaveBeenCalled();
        controller.abort(); expect(stop).not.toHaveBeenCalled(); expect(remove).toHaveBeenCalledOnce();
        expect(frames('same.wav')).toEqual([foreign]); expect(foreign.volume).toBe(0.9);
    });

    it('does not let an old BGM abort affect a replacement that reuses the same instance', async () => {
        const audio = manager(), fresh = new AbortController(), old = new AbortController();
        const remove = vi.spyOn(old.signal, 'removeEventListener');
        await audio.playBgm('same.wav', true, 0.2, { signal: old.signal }); const first = latest();
        await audio.playBgm('same.wav', false, 0.8, { signal: fresh.signal }); const replacement = latest();
        expect(replacement).toBe(first); expect(remove).toHaveBeenCalledOnce();
        old.abort(); expect(audio.currentBgmUrl).toBe('same.wav'); expect(frames('same.wav')).toEqual([replacement]);
        expect(replacement.loop).toBe(false); fresh.abort(); expect(frames('same.wav')).toHaveLength(0);
    });

    it('shares one lifetime abort listener and removes it after all natural completions', async () => {
        const audio = manager(), group = new AbortController();
        const addListener = vi.spyOn(group.signal, 'addEventListener'), remove = vi.spyOn(group.signal, 'removeEventListener');
        await Promise.all(Array.from({ length: 20 }, () => audio.playSfx('shared.wav', 1, { signal: group.signal })));
        expect(addListener).toHaveBeenCalledOnce(); const playing = [...frames('shared.wav')];
        for (const frame of playing) frame.emit('end');
        expect(remove).toHaveBeenCalledOnce(); expect(frames('shared.wav')).toHaveLength(0);
    });

    it.each(['pause', 'resume'] as const)('keeps started BGM but cancels pending replacement on %s', async action => {
        const audio = manager(), handler = bgm(audio);
        await handler.execute({ action: 'play', assetUrl: 'active.ogg', type: 'bgm' }); const active = latest();
        const finish = delayedLoads();
        const pending = handler.execute({ action: 'play', assetUrl: 'pending.ogg', type: 'bgm' }); await flush();
        await handler.execute({ action, type: 'bgm' }); finish('pending.ogg'); await pending;
        expect(audio.currentBgmUrl).toBe('active.ogg'); expect(frames('active.ogg')).toEqual([active]);
        expect(active.paused).toBe(action === 'pause'); handler.destroy();
    });
    it.each(['bgm', 'sfx', 'cue'] as const)('ignores pre-aborted %s requests without retiring existing music', async kind => {
        const audio = manager(), controller = new AbortController();
        await audio.playBgm('active.ogg', true); const active = latest(); controller.abort();
        if (kind === 'bgm') await audio.playBgm('new.ogg', true, 1, { signal: controller.signal });
        else if (kind === 'sfx') await audio.playSfx('new.wav', 1, { signal: controller.signal });
        else await audio.playCue('missing.json', 'hit', { signal: controller.signal });
        expect(library.add).toHaveBeenCalledOnce(); expect(library.play).toHaveBeenCalledOnce();
        expect(frames('active.ogg')).toEqual([active]); expect(audio.currentBgmUrl).toBe('active.ogg');
    });

    it('does not replace a newer audiosheet registration with an older pending source', async () => {
        const audio = manager(), finish = delayedLoads();
        const old = audio.loadAudiosheet('same.json', { cues: { old: { start: 0 } }, source: 'old.wav' });
        await audio.loadAudiosheet('same.json', { cues: { fresh: { start: 2 } }, source: 'fresh.wav' }, { preload: false });
        finish('old.wav'); await old;
        const cue = audio.playCue('same.json', 'fresh'); finish('fresh.wav'); await cue;
        expect(library.play).toHaveBeenCalledOnce(); expect(frames('fresh.wav')).toHaveLength(1);
        await expect(audio.playCue('same.json', 'old')).rejects.toThrow('not found');
    });

    const cueDescriptor = { cues: { hit: { duration: 0.5, loop: true, start: 1, volume: 0.5 } }, source: 'source.wav' };
    for (const kind of ['bgm', 'sfx'] as const) {
        for (const boundary of ['reset', 'destroy'] as const) {
            it.each(['descriptor', 'source resolution'] as const)(`retires ${kind} cue at %s on ${boundary}`, async phase => {
                const audio = manager(), descriptor = deferred<unknown>(), source = deferred<string>();
                const assets = createAssetManagerMock({
                    load: <T>() => phase === 'descriptor' ? descriptor.promise as Promise<T> : Promise.resolve(cueDescriptor as T),
                    resolve: url => phase === 'source resolution' ? source.promise : Promise.resolve(url),
                });
                const state = createStateManagerMock();
                const handler = kind === 'bgm' ? new BgmHandler(assets, audio, createLoggerMock(), state, createEventBusMock()) : new SfxHandler(assets, audio, createLoggerMock());
                const pending = kind === 'bgm' ? (handler as BgmHandler).execute({ action: 'play', assetUrl: 'sfx/sheet.json:hit', type: 'bgm' })
                    : (handler as SfxHandler).execute({ assetUrl: 'sfx/sheet.json:hit', type: 'sfx' });
                await flush(); handler[boundary](); descriptor.resolve(cueDescriptor); source.resolve('sfx/source.wav'); await pending;
                expect(library.add).not.toHaveBeenCalled(); expect(library.play).not.toHaveBeenCalled(); expect(state.system.bgm).toBeUndefined(); handler.destroy();
            });

            it(`retires ${kind} cue registration during shared preload on ${boundary}`, async () => {
                const audio = manager(), finish = delayedLoads();
                const assets = createAssetManagerMock({ load: <T>() => Promise.resolve(cueDescriptor as T) });
                const handler = kind === 'bgm' ? new BgmHandler(assets, audio, createLoggerMock(), createStateManagerMock(), createEventBusMock()) : new SfxHandler(assets, audio, createLoggerMock());
                const pending = kind === 'bgm' ? (handler as BgmHandler).execute({ action: 'play', assetUrl: 'sfx/sheet.json:hit', type: 'bgm' })
                    : (handler as SfxHandler).execute({ assetUrl: 'sfx/sheet.json:hit', type: 'sfx' });
                await flush(); handler[boundary](); await pending;
                expect(library.play).not.toHaveBeenCalled(); finish('sfx/source.wav'); await flush();
                await expect(audio.playCue('sfx/sheet.json', 'hit')).rejects.toThrow('not loaded'); handler.destroy();
            });

            it(`retires ${kind} cue during the real manager playback await on ${boundary}`, async () => {
                const audio = manager(), reached = deferred<void>();
                const assets = createAssetManagerMock({ load: <T>() => Promise.resolve(cueDescriptor as T) });
                const handler = kind === 'bgm' ? new BgmHandler(assets, audio, createLoggerMock(), createStateManagerMock(), createEventBusMock()) : new SfxHandler(assets, audio, createLoggerMock());
                const original = audio.playCue.bind(audio);
                vi.spyOn(audio, 'playCue').mockImplementation((sheet, cue, options) => { reached.resolve(); return original(sheet, cue, options); });
                const pending = kind === 'bgm' ? (handler as BgmHandler).execute({ action: 'play', assetUrl: 'sfx/sheet.json:hit', type: 'bgm' })
                    : (handler as SfxHandler).execute({ assetUrl: 'sfx/sheet.json:hit', type: 'sfx' });
                await reached.promise; handler[boundary](); await pending;
                expect(library.play).not.toHaveBeenCalled(); handler.destroy();
            });
        }
    }

    it('preserves cue gain/loop bounds and same-source foreign channels when a handler is reset', async () => {
        const audio = manager();
        const assets = createAssetManagerMock({ load: <T>() => Promise.resolve(cueDescriptor as T) });
        const handler = new SfxHandler(assets, audio, createLoggerMock());
        await handler.execute({ assetUrl: 'sfx/sheet.json:hit', type: 'sfx' }); const owned = latest();
        expect(owned.loop).toBe(true); expect(owned.volume).toBe(0.4);
        await audio.playCue('sfx/sheet.json', 'hit', { volume: 0.3 }); const direct = latest();
        await audio.playBgm('sfx/source.wav', true); const music = latest();
        handler.reset(); expect(frames('sfx/source.wav')).toEqual([direct, music]);
        expect(library.play.mock.calls[0][1]).toMatchObject({ end: 1.5, loop: true, start: 1, volume: 0.4 }); handler.destroy();
    });

    it('stops its detached old Sound instance without touching a foreign alias replacement', async () => {
        const audio = manager(), controller = new AbortController();
        await audio.playSfx('old.wav', 0.4, { signal: controller.signal }); const old = latest();
        const key = alias('old.wav'), owned = library['find'](key)!;
        const foreignSound = library.add(key, { url: 'foreign.wav' });
        const foreign = library.play(key, { loop: true, volume: 0.9 });
        controller.abort(); expect(owned.instances).toHaveLength(0); expect(foreignSound.instances).toEqual([foreign]);
        expect(foreign).not.toBe(old); expect(foreign.volume).toBe(0.9);
    });

    it('fences a BGM replacement when stopping its predecessor reentrantly admits a newer request', async () => {
        const audio = manager();
        await audio.playBgm('first.ogg', true); const first = latest();
        await audio.preloadAudio('second.ogg'); await audio.preloadAudio('third.ogg');
        let third: Promise<void> | undefined;
        first.on('stop', () => { third = audio.playBgm('third.ogg', true); });
        await audio.playBgm('second.ogg', true); await third;
        expect(audio.currentBgmUrl).toBe('third.ogg');
        expect(library.play).toHaveBeenCalledTimes(2); expect(frames('second.ogg')).toHaveLength(0);
    });

    it('does not publish handler state after a direct manager stop cancelled its pending request', async () => {
        const audio = manager(), state = createStateManagerMock();
        const handler = new BgmHandler(createAssetManagerMock(), audio, createLoggerMock(), state, createEventBusMock());
        await audio.preloadAudio('old.ogg');
        const pending = handler.execute({ action: 'play', assetUrl: 'old.ogg', type: 'bgm' });
        await Promise.resolve(); audio.stopAll(); await pending;
        expect(state.system.bgm).toBeUndefined(); expect(library.play).not.toHaveBeenCalled(); handler.destroy();
    });

});
