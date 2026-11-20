import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@pixi/sound', async () => {
    const { createPixiSoundMock } = await import('../../test-utils/pixiSoundMock');
    return {
        sound: createPixiSoundMock(),
    };
});

import { sound } from '@pixi/sound';

import { createMockSound } from '../../test-utils/pixiSoundMock';
import { AudioManager } from '../AudioManager';

type SoundMock = {
    add: ReturnType<typeof vi.fn>;
    exists: ReturnType<typeof vi.fn>;
    find: ReturnType<typeof vi.fn>;
    play: ReturnType<typeof vi.fn>;
    remove: ReturnType<typeof vi.fn>;
    removeAll: ReturnType<typeof vi.fn>;
    stop: ReturnType<typeof vi.fn>;
};

describe('AudioManager.playSfx', () => {
    const soundMock = sound as unknown as SoundMock;
    const aliasFor = (url: string): string => soundMock.add.mock.calls.find(([, options]) => (options as { url: string }).url === url)![0] as string;

    beforeEach(() => {
        soundMock.add.mockClear();
        soundMock.exists.mockReset();
        const aliases = new Map<string, ReturnType<typeof createMockSound>>();
        soundMock.exists.mockImplementation((url: string) => aliases.has(url));
        soundMock.find.mockImplementation((url: string) => aliases.get(url));
        soundMock.remove.mockImplementation((url: string) => { aliases.get(url)?.destroy(); aliases.delete(url); });
        soundMock.removeAll.mockImplementation(() => aliases.clear());
        soundMock.add.mockImplementation((url: string, options: { loaded?: (error?: Error) => void }) => {
            const loadedSound = createMockSound();
            aliases.set(url, loadedSound);
            options.loaded?.();
            return loadedSound;
        });
        soundMock.play.mockClear();
        soundMock.stop.mockClear();
    });

    it('passes cue segment options through to pixi sound playback', async () => {
        const manager = new AudioManager({ sfxVolume: 0.5 });

        await manager.playSfx('assets/sfx/ui.wav', 0.8, {
            duration: 0.25,
            loop: true,
            start: 1.5,
        });

        expect(soundMock.play).toHaveBeenCalledWith(aliasFor('assets/sfx/ui.wav'), expect.objectContaining({
            end: 1.75,
            loop: true,
            start: 1.5,
            volume: 0.4,
        }));
    });

    it('uses Pixi playback defaults for a whole-file one-shot', async () => {
        const manager = new AudioManager({ sfxVolume: 1 });

        await manager.playSfx('assets/sfx/hit.wav', 0.6);

        expect(soundMock.play).toHaveBeenCalledWith(aliasFor('assets/sfx/hit.wav'), expect.objectContaining({
            loop: false,
            volume: 0.6,
        }));
        const options: unknown = soundMock.play.mock.lastCall?.[1];
        expect(options).not.toHaveProperty('start');
        expect(options).not.toHaveProperty('end');
    });

    it.each(['toString', 'constructor', '__proto__'])('refuses inherited cue name %s without loading audio', async cueName => {
        const manager = new AudioManager();
        await manager.loadAudiosheet('sheet', { cues: {}, source: 'sheet.wav' }, { preload: false });

        await expect(manager.playCue('sheet', cueName)).rejects.toThrow(`Cue '${cueName}' not found`);
        expect(soundMock.add).not.toHaveBeenCalled();
        expect(soundMock.play).not.toHaveBeenCalled();
    });

    it('does not invoke an inherited cue getter', async () => {
        const manager = new AudioManager();
        const cues = Object.create(Object.defineProperty({}, 'toString', {
            get: () => { throw new Error('Inherited getter invoked'); },
        })) as Record<string, { duration: number; start: number }>;
        await manager.loadAudiosheet('sheet', { cues, source: 'sheet.wav' }, { preload: false });

        await expect(manager.playCue('sheet', 'toString')).rejects.toThrow("Cue 'toString' not found");
        expect(soundMock.add).not.toHaveBeenCalled();
        expect(soundMock.play).not.toHaveBeenCalled();
    });

    it.each(['toString', 'constructor', '__proto__'])('plays an explicitly authored cue named %s', async cueName => {
        const manager = new AudioManager({ sfxVolume: 0.5 });
        const cues = Object.fromEntries([[cueName, { duration: 2, start: 3, volume: 0.4 }]]);
        await manager.loadAudiosheet('sheet', { cues, source: 'sheet.wav' }, { preload: false });
        await manager.playCue('sheet', cueName, { volume: 0.5 });

        expect(soundMock.play).toHaveBeenCalledWith(aliasFor('sheet.wav'), expect.objectContaining({
            end: 5, loop: false, start: 3, volume: 0.1,
        }));
        manager.destroy();
    });

    it('plays loaded audiosheet cues with cue bounds and cue volume scaling', async () => {
        const manager = new AudioManager({ sfxVolume: 0.5 });

        await manager.loadAudiosheet('assets/sfx/ui.sheet.json', {
            cues: {
                click: { duration: 0.25, start: 1.5, volume: 0.5 },
            },
            source: 'assets/sfx/ui.wav',
        });
        await manager.playCue('assets/sfx/ui.sheet.json', 'click', { volume: 0.8 });

        expect(soundMock.play).toHaveBeenCalledWith(aliasFor('assets/sfx/ui.wav'), expect.objectContaining({
            end: 1.75,
            loop: false,
            start: 1.5,
            volume: 0.2,
        }));
    });

    it('plays BGM cues as single-instance tracks and updates currentBgmUrl', async () => {
        const manager = new AudioManager({ bgmVolume: 0.5 });

        await manager.loadAudiosheet('assets/bgm/court.sheet.json', {
            cues: {
                loopMain: { duration: 16, start: 2 },
            },
            source: 'assets/bgm/court.mp3',
        });
        await manager.playCue('assets/bgm/court.sheet.json', 'loopMain', {
            channel: 'bgm',
            volume: 0.8,
        });

        expect(soundMock.play).toHaveBeenCalledWith(aliasFor('assets/bgm/court.mp3'), expect.objectContaining({
            end: 18,
            loop: true,
            start: 2,
            volume: 0.4,
        }));
        expect(manager.currentBgmUrl).toBe('assets/bgm/court.mp3');
    });

    it('stops previous BGM source when cue playback switches tracks', async () => {
        const manager = new AudioManager();
        await manager.playBgm('assets/bgm/old.mp3', true);

        await manager.loadAudiosheet('assets/bgm/new.sheet.json', {
            cues: {
                intro: { start: 0 },
            },
            source: 'assets/bgm/new.mp3',
        });
        await manager.playCue('assets/bgm/new.sheet.json', 'intro', { channel: 'bgm' });

        expect((soundMock.add.mock.results[0].value as ReturnType<typeof createMockSound>).instances).toHaveLength(0);
        expect(soundMock.stop).not.toHaveBeenCalled();
    });

    it('deduplicates loading aliases, rejects every waiter on failure and retries cleanly', async () => {
        const manager = new AudioManager();
        let finish!: (error?: Error) => void;
        const aliases = new Map<string, { isLoaded: boolean }>();
        soundMock.exists.mockImplementation((url: string) => aliases.has(url));
        soundMock.find.mockImplementation((url: string) => aliases.get(url));
        soundMock.remove.mockImplementation((url: string) => aliases.delete(url));
        soundMock.add.mockImplementation((url: string, options: { loaded: (error?: Error) => void }) => {
            const pendingSound = { isLoaded: false };
            aliases.set(url, pendingSound);
            finish = error => {
                pendingSound.isLoaded = !error;
                options.loaded(error);
            };
            return pendingSound;
        });
        const first = manager.preloadAudio('pending.wav');
        const second = manager.preloadAudio('pending.wav');
        expect(second).toBe(first);
        expect(manager.audioExists('pending.wav')).toBe(false);
        const failures = Promise.all([expect(first).rejects.toThrow('Load failed'), expect(second).rejects.toThrow('Load failed')]);
        finish(new Error('Load failed'));
        await failures;
        expect(aliases.size).toBe(0);
        const retry = manager.preloadAudio('pending.wav');
        finish();
        await retry;
        expect(manager.audioExists('pending.wav')).toBe(true);
        expect(soundMock.add).toHaveBeenCalledTimes(2);
    });

    it('does not remove a replacement alias when an older load fails', async () => {
        const manager = new AudioManager();
        let finish!: (error?: Error) => void;
        const owned = createMockSound(false);
        let alias = owned;
        let aliasKey: string | undefined;
        soundMock.exists.mockImplementation((url: string) => url === aliasKey);
        soundMock.find.mockImplementation(() => alias);
        soundMock.add.mockImplementation((url: string, options: { loaded: (error?: Error) => void }) => {
            aliasKey = url;
            finish = options.loaded;
            return alias;
        });
        const pending = manager.preloadAudio('replaced.wav');
        soundMock.remove.mockClear();
        alias = createMockSound();
        const failure = expect(pending).rejects.toThrow('Old load failed');
        finish(new Error('Old load failed'));
        await failure;
        expect(soundMock.remove).not.toHaveBeenCalled();
        expect(owned.destroy).toHaveBeenCalledExactlyOnceWith();
        expect(alias.destroy).not.toHaveBeenCalled();
        expect(manager.audioExists('replaced.wav')).toBe(false);
    });

    it('rejects destroyed pending sheets and cannot publish them after late completion', async () => {
        const manager = new AudioManager();
        let finish!: () => void;
        soundMock.add.mockImplementation((_url: string, options: { loaded: () => void }) => {
            finish = options.loaded;
            return createMockSound(false);
        });
        const pending = manager.loadAudiosheet('sheet.json', { cues: { cue: { start: 0 } }, source: 'pending.wav' });
        const failure = expect(pending).rejects.toThrow('destroyed');
        manager.destroy();
        await failure;
        finish();
        await expect(manager.playCue('sheet.json', 'cue')).rejects.toThrow('destroyed');
        expect(manager.audioExists('pending.wav')).toBe(false);
        expect(soundMock.play).not.toHaveBeenCalled();
    });
});
