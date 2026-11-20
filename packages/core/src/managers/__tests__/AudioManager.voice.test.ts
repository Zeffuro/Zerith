import type { Mock } from 'vitest';

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@pixi/sound', async () => {
    const { createPixiSoundMock } = await import('../../test-utils/pixiSoundMock');
    return { sound: createPixiSoundMock() };
});

import { sound } from '@pixi/sound';
import { DOMAdapter, EventEmitter } from 'pixi.js';

import { readAudioInventory } from '../../runtime/audioInventory';
import { createMockSound, createPixiSoundMock } from '../../test-utils/pixiSoundMock';
import { AudioManager } from '../AudioManager';

type Load = { alias: string; finish: (error?: Error) => void; resource: Resource; url: string };
type Play = { alias: string; instance: Instance; options: { complete: () => void; volume: number } };
type Resource = ReturnType<typeof createMockSound>;

// eslint-disable-next-line unicorn/prefer-event-target -- Pixi media instances use EventEmitter.
class Instance extends EventEmitter {
    public paused = false;
    public volume = 1;
}

const library = sound as unknown as {
    play: Mock<(...arguments_: unknown[]) => Instance | Promise<Instance>>;
} & Omit<ReturnType<typeof createPixiSoundMock>, 'play'>;
let aliases: Map<string, Resource>;
let loads: Load[];
let plays: Play[];
let delayed: boolean;

function complete(play: Play): void {
    play.options.complete();
    play.instance.removeAllListeners();
}

async function flush(): Promise<void> {
    for (let index = 0; index < 10; index++) await Promise.resolve();
}

describe('owned dialogue voice playback', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        vi.clearAllMocks();
        aliases = new Map();
        loads = [];
        plays = [];
        delayed = false;
        library.useLegacy = true;
        library.exists.mockImplementation(alias => aliases.has(alias));
        library.find.mockImplementation(alias => aliases.get(alias));
        library.add.mockImplementation((alias, options) => {
            const resource = createMockSound(!delayed);
            const finish = (error?: Error) => { resource.isLoaded = !error; options.loaded?.(error); };
            aliases.set(alias, resource);
            loads.push({ alias, finish, resource, url: options.url });
            if (!delayed) finish();
            return resource;
        });
        library.remove.mockImplementation(alias => { aliases.get(alias)?.destroy(); aliases.delete(alias); });
        library.play.mockImplementation((...arguments_: unknown[]) => {
            const [alias, options] = arguments_ as [string, Play['options']];
            const instance = new Instance();
            instance.volume = options.volume;
            aliases.get(alias)!.instances.push(instance);
            plays.push({ alias, instance, options });
            return instance;
        });
    });

    it('reports detached authored voice identity through load, pause, playback and completion', async () => {
        delayed = true;
        const manager = new AudioManager();
        const source = { cue: 'intro', kind: 'cue' as const, sheet: '/voices.sheet.json' };
        const voice = manager.playVoiceLine('blob:resolved', { characterId: 'hero', source });
        const loading = readAudioInventory(manager);
        expect(loading?.rows).toEqual([{ channel: 'voice', characterId: 'hero', loop: false, source, state: 'loading' }]);
        expect(loading?.rows[0]?.source).not.toBe(source);
        const returned = loading?.rows[0]?.source;
        if (returned) Reflect.set(returned, 'sheet', 'edited outside');
        expect(readAudioInventory(manager)?.rows[0]?.source).toEqual(source);
        voice.pause();
        expect(readAudioInventory(manager)?.rows[0]?.state).toBe('paused');
        expect(library.play).not.toHaveBeenCalled();
        loads[0].finish();
        await flush();
        expect(plays[0].instance.paused).toBe(true);
        voice.resume();
        expect(readAudioInventory(manager)?.rows[0]?.state).toBe('playing');
        plays[0].instance.paused = true;
        expect(readAudioInventory(manager)?.rows[0]?.state).toBe('paused');
        complete(plays[0]);
        await voice.finished;
        expect(readAudioInventory(manager)?.rows).toEqual([]);
        manager.destroy();
    });

    it('allows a reentrant stop to retire the voice before copying diagnostic metadata', async () => {
        const manager = new AudioManager();
        const source = new Proxy({ kind: 'url' as const, url: '/voice.wav' }, {
            getOwnPropertyDescriptor(target, property) {
                manager.stopAll();
                return Reflect.getOwnPropertyDescriptor(target, property);
            },
        });
        const voice = manager.playVoiceLine('blob:resolved', { source });
        await expect(voice.finished).resolves.toEqual({ reason: 'stopped' });
        expect(library.add).not.toHaveBeenCalled();
        expect(readAudioInventory(manager)?.rows).toEqual([]);
        manager.destroy();
    });

    it('plays at voice gain, updates only its live instance and releases the decoded clip on completion', async () => {
        const manager = new AudioManager({ masterVolume: 0.5, voiceVolume: 0.8 });
        const voice = manager.playVoiceLine('line.wav', { volume: 0.5 });
        expect(voice.state).toBe('loading');
        await flush();
        expect(voice.state).toBe('playing');
        expect(plays[0].options.volume).toBe(0.4);
        expect(loads[0].resource.volume).toBe(0.5);
        manager.setVolume('voice', 0.2);
        expect(plays[0].instance.volume).toBe(0.1);
        manager.muted = true;
        expect(loads[0].resource.volume).toBe(0);
        manager.muted = false;
        manager.setMasterVolume(0.7);
        expect(loads[0].resource.volume).toBe(0.7);
        complete(plays[0]);
        expect(loads[0].resource.destroy).not.toHaveBeenCalled();
        await expect(voice.finished).resolves.toEqual({ reason: 'completed' });
        expect(voice.state).toBe('completed');
        expect(loads[0].resource.destroy).toHaveBeenCalledTimes(1);
        manager.setVolume('voice', 1);
        voice.pause();
        voice.resume();
        voice.stop();
        manager.destroy();
        expect(plays[0].instance.volume).toBe(0.1);
        expect(plays[0].instance.paused).toBe(false);
        expect(loads[0].resource.destroy).toHaveBeenCalledTimes(1);
    });

    it('isolates concurrent voices from each other, music, effects and another manager using the same URL', async () => {
        const manager = new AudioManager();
        const other = new AudioManager();
        await manager.playBgm('shared.wav', true);
        await manager.playSfx('shared.wav');
        const first = manager.playVoiceLine('shared.wav', { characterId: 'hero' });
        const second = manager.playVoiceLine('shared.wav', { characterId: 'Hero' });
        const external = other.playVoiceLine('shared.wav', { characterId: 'hero' });
        await flush();
        expect(new Set(loads.map(load => load.alias)).size).toBe(4);
        manager.setCharacterVoiceVolumes({ hero: 0.25 });
        expect(plays.map(play => play.instance.volume)).toEqual([1, 1, 0.25, 1, 1]);
        first.stop();
        await first.finished;
        expect(second.state).toBe('playing');
        expect(external.state).toBe('playing');
        expect(loads[0].resource.destroy).not.toHaveBeenCalled();
        manager.stopAll();
        await second.finished;
        expect(external.state).toBe('playing');
        other.destroy();
        await external.finished;
        expect(library.stopAll).not.toHaveBeenCalled();
        expect(library.removeAll).not.toHaveBeenCalled();
    });

    it('composes captured cue and line gains with live character gain through loading, pause, resume and replay', async () => {
        delayed = true;
        const manager = new AudioManager({ masterVolume: 0.5, voiceVolume: 0.5 });
        const id = ' Hero ';
        const volumes = { [id]: 0.5 };
        manager.setCharacterVoiceVolumes(volumes);
        manager.muted = true;
        await manager.loadAudiosheet('sheet', { cues: { line: { duration: 2, start: 3, volume: 0.5 } }, source: 'sheet.wav' }, { preload: false });
        const cue = manager.playVoiceCue('sheet', 'line', { characterId: id, volume: 0.5 });
        const options = { characterId: id, volume: 0.5 };
        const line = manager.playVoiceLine('line.wav', options);
        options.characterId = id.trim();
        options.volume = 1;
        const release = manager.pauseVoiceLines();
        volumes[id] = 0.25;
        loads[0].finish();
        loads[1].finish();
        await flush();
        expect(plays[0].options).toMatchObject({ end: 5, start: 3, volume: 0.0625 });
        expect(plays[1].options.volume).toBe(0.125);
        expect(cue.state).toBe('paused');
        expect(line.state).toBe('paused');

        manager.setCharacterVoiceVolumes(volumes);
        expect(plays.map(play => play.instance.volume)).toEqual([0.03125, 0.0625]);
        expect(loads.map(load => load.resource.volume)).toEqual([0, 0]);
        release();
        manager.muted = false;
        expect(plays.map(play => play.instance.paused)).toEqual([false, false]);
        expect(loads.map(load => load.resource.volume)).toEqual([0.5, 0.5]);
        manager.setVolume('voice', 1);
        expect(plays.map(play => play.instance.volume)).toEqual([0.0625, 0.125]);

        const replay = manager.playVoiceCue('sheet', 'line', { characterId: id, volume: 0.5 });
        manager.setCharacterVoiceVolumes({});
        loads[2].finish();
        await flush();
        expect(replay.state).toBe('playing');
        expect(plays.map(play => play.instance.volume)).toEqual([0.25, 0.5, 0.25]);
        manager.destroy();
    });

    it('uses bounded own gain entries without reading getters or changing exact character keys', async () => {
        const manager = new AudioManager();
        const idTooLong = 'a'.repeat(257);
        const volumes = Object.create({ inherited: 0 }) as Record<string, number>;
        Object.defineProperties(volumes, {
            ['__proto__']: { enumerable: true, value: 0.5 },
            [' a ']: { enumerable: true, value: -1 },
            ['getter']: { enumerable: true, get() { throw new Error('unexpected gain getter'); } },
            [idTooLong]: { enumerable: true, value: 0 },
        });
        Object.assign(volumes, { invalid: Number.NaN, over: 2 });
        for (let index = 0; index < 255; index++) volumes[`character-${index}`] = 0.5;
        manager.setCharacterVoiceVolumes(volumes);
        for (const characterId of ['__proto__', ' a ', 'a', 'inherited', 'getter', 'over', 'invalid', idTooLong, 'character-253', 'character-254', undefined]) {
            manager.playVoiceLine('line.wav', { characterId });
        }
        await flush();
        expect(plays.map(play => play.instance.volume)).toEqual([0.5, 0, 1, 1, 1, 1, 1, 1, 0.5, 1, 1]);
        manager.destroy();
    });

    it('handles synchronous completion before playback returns without touching a pooled instance', async () => {
        const instance = new Instance();
        library.play.mockImplementation((...arguments_: unknown[]) => {
            const [, options] = arguments_ as [string, Play['options']];
            options.complete();
            instance.volume = 99;
            return instance;
        });
        const manager = new AudioManager();
        const voice = manager.playVoiceLine('short.wav');
        await expect(voice.finished).resolves.toEqual({ reason: 'completed' });
        manager.setVolume('voice', 0);
        voice.pause();
        expect(instance.volume).toBe(99);
        expect(instance.paused).toBe(false);
        expect(instance.listenerCount('stop')).toBe(0);
    });

    it('settles an instance stop after Pixi has already retired the emitter', async () => {
        const voice = new AudioManager().playVoiceLine('stopped.wav');
        await flush();
        const instance = plays[0].instance;
        vi.spyOn(instance, 'off').mockImplementation(() => { throw new Error('retired emitter'); });
        expect(() => instance.emit('stop')).not.toThrow();
        await expect(voice.finished).resolves.toEqual({ reason: 'stopped' });
        expect(loads[0].resource.destroy).toHaveBeenCalledTimes(1);
    });

    it.each(['remove', 'replace'] as const)('retires externally %s audio without touching its pooled instance or a replacement alias', async action => {
        const manager = new AudioManager();
        const voice = manager.playVoiceLine('external.wav', { characterId: 'hero' });
        await flush();
        const owned = loads[0];
        const instance = plays[0].instance;
        vi.spyOn(instance, 'off').mockImplementation(() => { throw new Error('pooled emitter'); });
        Object.defineProperty(instance, 'paused', { set() { throw new Error('pooled instance'); } });
        Object.defineProperty(instance, 'volume', { set() { throw new Error('pooled instance'); } });
        const external = createMockSound();
        if (action === 'remove') library.remove(owned.alias);
        else aliases.set(owned.alias, external);
        const finished = vi.fn();
        void voice.finished.then(finished);
        expect(readAudioInventory(manager)?.rows).toEqual([]);
        await flush();
        expect(finished).not.toHaveBeenCalled();
        expect(() => manager.setCharacterVoiceVolumes({ hero: 0.2 })).not.toThrow();
        expect(() => manager.setVolume('voice', 0.2)).not.toThrow();
        expect(() => voice.pause()).not.toThrow();
        expect(() => voice.resume()).not.toThrow();
        await expect(voice.finished).resolves.toEqual({ reason: 'stopped' });
        expect(owned.resource.destroy).toHaveBeenCalledTimes(1);
        expect(external.destroy).not.toHaveBeenCalled();
        if (action === 'replace') expect(aliases.get(owned.alias)).toBe(external);
    });

    it.each(['stop', 'abort', 'stopAll', 'destroy'] as const)('settles %s during decode and disposes only after the decoder finishes', async action => {
        delayed = true;
        const controller = new AbortController();
        const manager = new AudioManager();
        const voice = manager.playVoiceLine('late.wav', { signal: controller.signal });
        if (action === 'stop') voice.stop();
        else if (action === 'abort') controller.abort();
        else manager[action]();
        await expect(voice.finished).resolves.toEqual({ reason: 'stopped' });
        expect(loads[0].resource.destroy).not.toHaveBeenCalled();
        loads[0].finish();
        await flush();
        expect(library.play).not.toHaveBeenCalled();
        expect(loads[0].resource.destroy).toHaveBeenCalledTimes(1);
        loads[0].finish(new Error('repeated late failure'));
        expect(loads[0].resource.destroy).toHaveBeenCalledTimes(1);
    });

    it('does not allocate or play for an already aborted line', async () => {
        const controller = new AbortController();
        controller.abort();
        const voice = new AudioManager().playVoiceLine('never.wav', { signal: controller.signal });
        await expect(voice.finished).resolves.toEqual({ reason: 'stopped' });
        expect(library.add).not.toHaveBeenCalled();
        expect(library.play).not.toHaveBeenCalled();
    });

    it('aborts a pending network request and ignores a late response', async () => {
        library.useLegacy = false;
        let resolve!: (response: Response) => void;
        const fetch = vi.spyOn(DOMAdapter.get(), 'fetch').mockReturnValue(new Promise(done => { resolve = done; }));
        const manager = new AudioManager();
        const voice = manager.playVoiceLine('network.wav');
        voice.stop();
        await voice.finished;
        expect((fetch.mock.calls[0][1] as RequestInit).signal?.aborted).toBe(true);
        resolve(new Response(new Uint8Array([1])));
        await flush();
        expect(library.add).not.toHaveBeenCalled();
        expect(library.play).not.toHaveBeenCalled();
    });

    it.each(['decode', 'play'] as const)('reports %s failure once and releases its resource', async failure => {
        const error = new Error('failed');
        delayed = failure === 'decode';
        if (failure === 'play') library.play.mockRejectedValue(error);
        const voice = new AudioManager().playVoiceLine('broken.wav');
        if (failure === 'decode') loads[0].finish(error);
        await expect(voice.finished).resolves.toEqual({ error, reason: 'failed' });
        expect(loads[0].resource.destroy).toHaveBeenCalledTimes(1);
        expect(voice.state).toBe('failed');
    });

    it('does not adopt or dispose an external replacement of its loading alias', async () => {
        delayed = true;
        const voice = new AudioManager().playVoiceLine('replaced.wav');
        const external = createMockSound();
        aliases.set(loads[0].alias, external);
        loads[0].finish();
        await expect(voice.finished).resolves.toMatchObject({ reason: 'failed' });
        expect(external.destroy).not.toHaveBeenCalled();
        expect(aliases.get(loads[0].alias)).toBe(external);
        expect(loads[0].resource.destroy).toHaveBeenCalledTimes(1);
    });

    it('a menu pause owns only voices active at acquisition and never resumes a later manual pause', async () => {
        const manager = new AudioManager();
        const first = manager.playVoiceLine('first.wav');
        const alreadyPaused = manager.playVoiceLine('paused.wav');
        alreadyPaused.pause();
        const release = manager.pauseVoiceLines();
        const replay = manager.playVoiceLine('history.wav');
        await flush();
        expect(first.state).toBe('paused');
        expect(alreadyPaused.state).toBe('paused');
        expect(replay.state).toBe('playing');
        first.resume();
        first.pause();
        release();
        release();
        expect(first.state).toBe('paused');
        expect(alreadyPaused.state).toBe('paused');
        manager.destroy();
    });

    it('resumes its still-owned loading/playing voices once and tolerates completion while paused', async () => {
        const manager = new AudioManager();
        const first = manager.playVoiceLine('first.wav');
        const second = manager.playVoiceLine('second.wav');
        const release = manager.pauseVoiceLines();
        await flush();
        expect(plays.every(play => play.instance.paused)).toBe(true);
        complete(plays[0]);
        release();
        expect(first.state).toBe('completed');
        expect(second.state).toBe('playing');
        expect(plays[1].instance.paused).toBe(false);
        manager.destroy();
    });

    it('cancels delayed playback completion without attaching to its retired instance', async () => {
        let resolve!: (instance: Instance) => void;
        library.play.mockReturnValue(new Promise(done => { resolve = done; }));
        const manager = new AudioManager();
        const voice = manager.playVoiceLine('slow-start.wav');
        await flush();
        voice.stop();
        await voice.finished;
        const recycled = new Instance();
        recycled.volume = 99;
        resolve(recycled);
        await flush();
        expect(recycled.volume).toBe(99);
        expect(recycled.listenerCount('stop')).toBe(0);
        expect(loads[0].resource.destroy).toHaveBeenCalledTimes(1);
    });

    it.each(['toString', 'constructor', '__proto__'])('refuses inherited voice cue %s without loading audio', async cueName => {
        const manager = new AudioManager();
        await manager.loadAudiosheet('sheet', { cues: {}, source: 'sheet.wav' }, { preload: false });
        expect(() => manager.playVoiceCue('sheet', cueName)).toThrow('Unknown voice cue');
        expect(library.add).not.toHaveBeenCalled();
        expect(library.play).not.toHaveBeenCalled();
    });

    it('does not invoke an inherited voice cue getter', async () => {
        const manager = new AudioManager();
        const cues = Object.create(Object.defineProperty({}, 'toString', {
            get: () => { throw new Error('Inherited getter invoked'); },
        })) as Record<string, { duration: number; start: number }>;
        await manager.loadAudiosheet('sheet', { cues, source: 'sheet.wav' }, { preload: false });
        expect(() => manager.playVoiceCue('sheet', 'toString')).toThrow('Unknown voice cue');
        expect(library.add).not.toHaveBeenCalled();
        expect(library.play).not.toHaveBeenCalled();
    });

    it.each(['toString', 'constructor', '__proto__'])('plays and releases an explicitly authored voice cue named %s', async cueName => {
        const manager = new AudioManager({ voiceVolume: 0.5 });
        const cues = Object.fromEntries([[cueName, { duration: 2, start: 3, volume: 0.4 }]]);
        await manager.loadAudiosheet('sheet', { cues, source: 'sheet.wav' }, { preload: false });
        const voice = manager.playVoiceCue('sheet', cueName, { volume: 0.5 });
        await flush();
        expect(plays[0].options).toMatchObject({ end: 5, loop: false, start: 3, volume: 0.1 });
        complete(plays[0]);
        await expect(voice.finished).resolves.toEqual({ reason: 'completed' });
        expect(loads[0].resource.destroy).toHaveBeenCalledTimes(1);
        manager.destroy();
    });

    it('uses non-looping audiosheet bounds and cue gain without retaining the voice resource', async () => {
        const manager = new AudioManager({ voiceVolume: 0.5 });
        await manager.loadAudiosheet('sheet', { cues: { line: { duration: 2, loop: true, start: 3, volume: 0.4 } }, source: 'sheet.wav' }, { preload: false });
        const voice = manager.playVoiceCue('sheet', 'line', { volume: 0.5 });
        await flush();
        expect(plays[0].options).toMatchObject({ end: 5, loop: false, start: 3, volume: 0.1 });
        complete(plays[0]);
        await voice.finished;
        expect(loads[0].resource.destroy).toHaveBeenCalledTimes(1);
        expect(() => manager.playVoiceCue('sheet', 'missing')).toThrow('Unknown voice cue');
    });

    it.each([{ start: -1 }, { duration: 0 }, { volume: Number.NaN }, { duration: Number.MAX_VALUE, start: Number.MAX_VALUE }])('rejects invalid playback bounds/gain before allocating (%j)', options => {
        expect(() => new AudioManager().playVoiceLine('invalid.wav', options)).toThrow('Voice');
        expect(library.add).not.toHaveBeenCalled();
    });
});
