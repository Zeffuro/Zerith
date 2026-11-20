import { describe, expect, it, vi } from 'vitest';

import type { IAssetManager, IAudioManager, VoicePlayback, VoicePlaybackResult } from '../../interfaces/managers';

import { HistoryManager } from '../../managers/HistoryManager';
import { withoutMalformedHistoryVoices } from '../../managers/historyVoice';
import { HistoryVoicePlayer } from '../HistoryVoicePlayer';

function fixture() {
    const load = vi.fn<(path: string) => Promise<unknown>>();
    const pause = vi.fn();
    const stopped = vi.fn();
    const resolve = vi.fn((path: string) => Promise.resolve(`owner/${path}`));
    const play = vi.fn((_url: string, options: { signal: AbortSignal }) => {
        const finish = Promise.withResolvers<VoicePlaybackResult>();
        const stop = () => { stopped(); finish.resolve({ reason: 'stopped' }); };
        options.signal.addEventListener('abort', stop, { once: true });
        return { finished: finish.promise, pause, resume: vi.fn(), state: 'playing', stop } satisfies VoicePlayback;
    });
    return { load, pause, play, player: new HistoryVoicePlayer({ load, resolve } as unknown as IAssetManager, { playVoiceLine: play } as unknown as IAudioManager), resolve, stopped };
}

describe('history voice replay', () => {
    it('keeps portable clip data detached and drops malformed optional save fields without reading getters', () => {
        const history = new HistoryManager();
        const voice = { assetUrl: './voice/line.wav', characterId: 'Exact ID', volume: 0.4 };
        history.push('Someone', 'This line', undefined, voice);
        voice.assetUrl = 'wrong.wav';
        const saved = history.serialize();
        const restored = new HistoryManager();
        restored.deserialize(saved);
        expect(restored.getAll()[0]?.voice).toEqual({ assetUrl: 'voice/line.wav', characterId: 'Exact ID', volume: 0.4 });
        expect(restored.getAll()[0]?.voice).not.toBe(saved[0]?.voice);

        const read = vi.fn(() => { throw new Error('getter'); });
        const cyclic: { self?: object } = {};
        cyclic.self = cyclic;
        const data = { history: ['http://invalid/pipe', '//invalid/a.wav', 'voice/%2e%2e/out.wav', 'blob:abc', 'a.wav'.repeat(300)]
            .map(assetUrl => ({ speaker: '', text: 'Retained', timestamp: 1, voice: { assetUrl } })) };
        const accessor = Object.defineProperty({ speaker: '', text: 'Accessor', timestamp: 2 }, 'voice', { enumerable: true, get: read });
        const system = { history: [...data.history, accessor, { speaker: '', text: 'Cycle', timestamp: 3, voice: cyclic }, ...saved] };
        expect(withoutMalformedHistoryVoices(system)).toEqual({ history: [...data.history.map(({ speaker, text, timestamp }) => ({ speaker, text, timestamp })),
            { speaker: '', text: 'Accessor', timestamp: 2 }, { speaker: '', text: 'Cycle', timestamp: 3 }, ...saved] });
        expect(read).not.toHaveBeenCalled();
    });

    it('keeps the latest selection and stops only the owned clip when closed', async () => {
        const { play, player, resolve, stopped } = fixture();
        const loading = Promise.withResolvers<string>();
        resolve.mockReturnValueOnce(loading.promise);
        const retired = player.play({ assetUrl: 'voice/a.wav' }, () => true);
        const current = player.play({ assetUrl: 'voice/b.wav', characterId: 'A', volume: 0.5 }, () => true);
        await vi.waitFor(() => expect(play).toHaveBeenCalledTimes(1));
        loading.resolve('owner/voice/a.wav');
        expect(await retired).toBeUndefined();
        expect(play).toHaveBeenCalledWith('owner/voice/b.wav', expect.objectContaining({ characterId: 'A', volume: 0.5 }));
        player.stop();
        expect(await current).toBeUndefined();
        expect(stopped).toHaveBeenCalled();
    });

    it('gives a selection made during an ownership check priority over the retired request', async () => {
        const { pause, play, player, stopped } = fixture();
        let newer: Promise<undefined | VoicePlaybackResult> | undefined;
        const retired = player.play({ assetUrl: 'voice/a.wav' }, () => {
            newer ??= player.play({ assetUrl: '/voice/b.wav' }, () => true);
            return true;
        });
        expect(await retired).toBeUndefined();
        await vi.waitFor(() => expect(play).toHaveBeenCalledWith('owner/voice/b.wav', expect.any(Object)));
        expect(play).toHaveBeenCalledTimes(1);
        player.stop();
        await newer;
        expect(pause).toHaveBeenCalledBefore(stopped);
    });

    it('plays a local cue by segment without registering a shared sheet and refuses unsafe sources', async () => {
        const { load, play, player, resolve } = fixture();
        load.mockResolvedValueOnce({ cues: { line: { duration: 0.5, start: 0.25, volume: 0.2 } }, source: '../clip.wav' });
        const cue = { assetUrl: 'voice/sheets/sheet.json', cue: 'line', volume: 0.5 };
        const pending = player.play(cue, () => true);
        await vi.waitFor(() => expect(play).toHaveBeenCalledWith('owner/voice/clip.wav', expect.objectContaining({ duration: 0.5, start: 0.25, volume: 0.1 })));
        player.stop();
        await pending;
        load.mockResolvedValueOnce({ cues: { line: { start: 0 } }, source: '//remote/clip.wav' });
        const declined = await player.play(cue, () => true);
        expect(declined?.reason).toBe('failed');
        expect(resolve).toHaveBeenCalledTimes(1);
        expect(play).toHaveBeenCalledTimes(1);
    });
});
