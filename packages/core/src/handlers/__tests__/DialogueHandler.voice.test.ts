import { afterEach, describe, expect, it, vi } from 'vitest';

import type { IAudioManager, VoicePlayback, VoicePlaybackResult } from '../../interfaces/managers';

import { HistoryManager } from '../../managers/HistoryManager';
import { createAssetManagerMock, createAudioManagerMock, createDisplayManagerMock, createEventBusMock, createLoggerMock, createStateManagerMock } from '../../test-utils/audioHarness';
import { createFlowManagerHarness, flushAsync } from '../../test-utils/flowManagerHarness';
import { waitCommand } from '../../test-utils/scriptBuilders';
import { TypewriterController } from '../dialogue/TypewriterController';
import { type DialogueConfig, DialogueHandler } from '../DialogueHandler';

function fixture(voice: Parameters<DialogueHandler['execute']>[0]['voice'] = 'line.wav', config: Partial<DialogueConfig> = {}) {
    const command = { instant: true, lineId: 'one', speaker: 'aria', text: 'A spoken line.', type: 'dialogue' as const, voice };
    const context = createFlowManagerHarness([command, waitCommand()]);
    const resolveAsset = vi.fn((url: string) => Promise.resolve(url));
    const assets = createAssetManagerMock({ resolve: resolveAsset });
    const clips: ReturnType<typeof playback>[] = [];
    const playVoiceLine = vi.fn<IAudioManager['playVoiceLine']>(() => { const clip = playback(); clips.push(clip); return clip; });
    const playVoiceCue = vi.fn(() => { const clip = playback(); clips.push(clip); return clip; });
    const preloadAudio = vi.fn(() => Promise.resolve());
    const loadAudiosheet = vi.fn(() => Promise.resolve());
    const audio = createAudioManagerMock({ loadAudiosheet, playVoiceCue, playVoiceLine, preloadAudio });
    const display = createDisplayManagerMock();
    const events = createEventBusMock();
    const history = new HistoryManager();
    const logger = createLoggerMock();
    const warn = vi.fn();
    logger.warn = warn;
    const state = createStateManagerMock();
    const handler = new DialogueHandler(assets, {} as never, audio, display, events, context.flow, history, logger, state, {
        characters: { aria: { blipUrl: 'blip.wav', displayName: 'Aria', name: 'aria', voiceVolume: 0.5 } },
        typewriterSpeed: 0,
        ...config,
    });
    context.flow.registerHandler(handler);
    return { ...context, assets, audio, clips, command, handler, history, loadAudiosheet, logger, playVoiceCue, playVoiceLine, preloadAudio, resolveAsset, state, warn };
}

function playback() {
    let state: VoicePlayback['state'] = 'playing';
    let resolve!: (result: VoicePlaybackResult) => void;
    const finished = new Promise<VoicePlaybackResult>(done => { resolve = done; });
    const complete = (result?: VoicePlaybackResult) => { const resolved = result ?? { reason: 'completed' }; state = resolved.reason; resolve(resolved); };
    return {
        complete,
        finished,
        pause: vi.fn(() => { state = 'paused'; }),
        resume: vi.fn(() => { state = 'playing'; }),
        get state() { return state; },
        stop: vi.fn(() => complete({ reason: 'stopped' })),
    };
}

async function settle() { for (let index = 0; index < 12; index++) await flushAsync(); }

describe('recorded dialogue voice', () => {
    afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

    it('resolves the explicit attachment, applies character gain and omits typing blips', async () => {
        const context = fixture({ assetUrl: 'line.wav', volume: 0.8 });
        context.command.instant = false;
        const typewriter = vi.spyOn(TypewriterController.prototype, 'run').mockResolvedValue();
        await context.handler.execute(context.command);
        await settle();
        expect(context.playVoiceLine).toHaveBeenCalledWith('line.wav', expect.objectContaining({ volume: 0.4 }));
        expect(typewriter).toHaveBeenCalledWith(expect.objectContaining({ blipUrl: undefined }));
        expect(context.preloadAudio).not.toHaveBeenCalled();
        expect(context.state.system.dialogue?.text).toBe('A spoken line.');
        expect(context.history.length).toBe(1);
        context.flow.destroy();
    });

    it('waits for voice completion and then the reading delay before automatic continuation', async () => {
        vi.useFakeTimers();
        const context = fixture();
        context.handler.setAutoAdvanceDelay(100);
        context.flow.start();
        await settle();
        await vi.advanceTimersByTimeAsync(1000);
        expect(context.execute).not.toHaveBeenCalled();
        context.clips[0].complete();
        await settle();
        await vi.advanceTimersByTimeAsync(99);
        expect(context.execute).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        await settle();
        expect(context.execute).toHaveBeenCalledTimes(1);
        context.flow.destroy();
    });

    it('allows manual advance while auto mode is waiting for a long recording', async () => {
        const context = fixture();
        context.handler.setAutoAdvanceDelay(100);
        context.flow.start();
        await settle();
        await context.flow.playNext();
        expect(context.clips[0].stop).toHaveBeenCalledTimes(1);
        expect(context.execute).toHaveBeenCalledTimes(1);
        context.flow.destroy();
    });

    it('stops at advance into an injected choice before another dialogue executes', async () => {
        const context = fixture();
        const choice = vi.fn();
        context.flow.registerHandler({ autoNext: false, execute: choice, type: 'choice' });
        context.flow.start();
        await settle();
        context.flow.injectCommands([{ type: 'choice' }]);
        await context.flow.playNext();
        expect(choice).toHaveBeenCalledTimes(1);
        expect(context.clips[0].stop).toHaveBeenCalledTimes(1);
        context.flow.destroy();
    });

    it('continues an explicitly retained voice across advancement and stops it on reset', async () => {
        const context = fixture({ assetUrl: 'line.wav', onAdvance: 'continue' });
        context.flow.start();
        await settle();
        await context.flow.playNext();
        expect(context.clips[0].stop).not.toHaveBeenCalled();
        context.handler.reset();
        expect(context.clips[0].stop).toHaveBeenCalledTimes(1);
        context.flow.destroy();
    });

    it('never retains a paused pending continue voice after explicit advance', async () => {
        const context = fixture({ assetUrl: 'line.wav', onAdvance: 'continue' });
        await context.handler.execute(context.command);
        await settle();
        const release = context.handler.pauseVoice();
        context.handler.onAdvance();
        await settle();
        release();
        expect(context.clips[0].stop).toHaveBeenCalledTimes(1);
        expect(context.clips[0].resume).not.toHaveBeenCalled();
        context.flow.destroy();
    });

    it('replaces a retained recording when the next voiced line begins', async () => {
        const context = fixture({ assetUrl: 'line.wav', onAdvance: 'continue' });
        await context.handler.execute(context.command);
        await settle();
        await context.handler.execute({ ...context.command, voice: 'next.wav' });
        await settle();
        expect(context.clips[0].stop).toHaveBeenCalledTimes(1);
        expect(context.clips[1].state).toBe('playing');
        context.flow.destroy();
    });

    it('cancels a late asset resolution on advance without blocking text or starting stale audio', async () => {
        const context = fixture();
        let resolve!: (url: string) => void;
        context.assets.resolve = vi.fn(() => new Promise<string>(done => { resolve = done; }));
        context.flow.start();
        await settle();
        expect(context.state.system.dialogue?.text).toBe('A spoken line.');
        await context.flow.playNext();
        expect(context.execute).toHaveBeenCalledTimes(1);
        resolve('too-late.wav');
        await settle();
        expect(context.playVoiceLine).not.toHaveBeenCalled();
        context.flow.destroy();
    });

    it('pauses a line before asset resolution and resumes only the menu-owned pause', async () => {
        const context = fixture();
        let resolve!: (url: string) => void;
        context.assets.resolve = vi.fn(() => new Promise<string>(done => { resolve = done; }));
        await context.handler.execute(context.command);
        const release = context.handler.pauseVoice();
        resolve('line.wav');
        await settle();
        expect(context.clips[0].pause).toHaveBeenCalledTimes(1);
        release();
        release();
        expect(context.clips[0].resume).toHaveBeenCalledTimes(1);
        context.flow.destroy();
    });

    it('loads relative audiosheet sources without permanently preloading voice data', async () => {
        const context = fixture({ assetUrl: 'voices/chapter.sheet.json', cue: 'one' });
        context.assets.load = vi.fn(() => Promise.resolve({ cues: { one: { duration: 2, start: 1 } }, source: 'chapter.wav' })) as typeof context.assets.load;
        await context.handler.execute(context.command);
        await settle();
        expect(context.resolveAsset).toHaveBeenCalledWith('voices/chapter.wav');
        expect(context.loadAudiosheet).toHaveBeenCalledWith('voices/chapter.sheet.json', expect.objectContaining({ source: 'voices/chapter.wav' }), { preload: false });
        expect(context.playVoiceCue).toHaveBeenCalledWith('voices/chapter.sheet.json', 'one', expect.objectContaining({ volume: 0.5 }));
        context.flow.destroy();
    });

    it('a missing optional recording warns and still permits automatic text-only progress', async () => {
        vi.useFakeTimers();
        const context = fixture();
        context.assets.resolve = vi.fn(() => Promise.reject(new Error('missing')));
        context.handler.setAutoAdvanceDelay(100);
        context.flow.start();
        await settle();
        expect(context.warn).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(100);
        await settle();
        expect(context.execute).toHaveBeenCalledTimes(1);
        context.flow.destroy();
    });

    it('does not rearm an initial auto phase disabled and reenabled before voice completion', async () => {
        vi.useFakeTimers();
        const context = fixture();
        context.handler.setAutoAdvanceDelay(100);
        context.flow.start();
        await settle();
        context.handler.setAutoAdvanceDelay(undefined);
        context.handler.setAutoAdvanceDelay(100);
        context.clips[0].complete();
        await vi.advanceTimersByTimeAsync(100);
        await settle();
        expect(context.execute).not.toHaveBeenCalled();
        context.flow.destroy();
    });

    it('starts auto mode on a completed manual line while preserving the voice wait', async () => {
        vi.useFakeTimers();
        const context = fixture();
        context.flow.start();
        await settle();
        context.handler.setAutoAdvanceDelay(100);
        await vi.advanceTimersByTimeAsync(500);
        expect(context.execute).not.toHaveBeenCalled();
        context.clips[0].complete();
        await vi.advanceTimersByTimeAsync(100);
        await settle();
        expect(context.execute).toHaveBeenCalledTimes(1);
        context.flow.destroy();
    });

    it.each(['all', 'read'] as const)('%s skip stops an owned continued recording after an unvoiced line replaces it', async mode => {
        const context = fixture({ assetUrl: 'line.wav', onAdvance: 'continue' }, {
            authoredRead: false, readProgress: { getAll: () => [], hasRead: () => true, markRead: () => {} },
        });
        await context.handler.execute(context.command); await settle();
        context.handler.onAdvance();
        await context.handler.execute({ ...context.command, lineId: 'two', text: 'Unvoiced', voice: undefined }); await settle();
        expect(context.clips[0].state).toBe('playing');
        context.handler.setSkipMode(mode); await settle();
        expect(context.clips[0].stop).toHaveBeenCalledTimes(1);
        context.flow.destroy();
    });

    it.each([undefined, 'read'] as const)('keeps continued audio when %s mode does not authorize skipping an unidentified line', async mode => {
        const context = fixture({ assetUrl: 'line.wav', onAdvance: 'continue' });
        await context.handler.execute(context.command); await settle();
        context.handler.onAdvance();
        await context.handler.execute({ ...context.command, lineId: undefined, text: 'Unidentified', voice: undefined }); await settle();
        context.handler.setSkipMode(mode); await settle();
        expect(context.clips[0].stop).not.toHaveBeenCalled();
        expect(context.clips[0].state).toBe('playing');
        context.flow.destroy();
    });

    it('does not continue a newer line started by a stopped recording callback', async () => {
        const context = fixture({ assetUrl: 'line.wav', onAdvance: 'continue' });
        await context.handler.execute(context.command); await settle();
        const advance = vi.spyOn(context.flow, 'requestAutomaticContinuation').mockResolvedValue();
        context.clips[0].stop.mockImplementationOnce(() => {
            context.handler.setSkipMode(undefined);
            void context.handler.execute({ ...context.command, lineId: 'newer', text: 'Newer line', voice: 'newer.wav' });
            context.clips[0].complete({ reason: 'stopped' });
        });
        context.handler.setSkipMode('all'); await settle();
        expect(context.state.system.dialogue?.text).toBe('Newer line');
        expect(advance).not.toHaveBeenCalled();
        expect(context.clips).toHaveLength(2); expect(context.clips[1].state).toBe('playing');
        const resume = context.handler.pauseVoice();
        expect(context.clips[1].pause).toHaveBeenCalledTimes(1); resume();
        expect(context.clips[1].resume).toHaveBeenCalledTimes(1);
        context.flow.destroy();
    });

    it('keeps the newest voiced line when replacing a retained recording reenters playback', async () => {
        const context = fixture({ assetUrl: 'line.wav', onAdvance: 'continue' });
        await context.handler.execute(context.command); await settle();
        context.clips[0].stop.mockImplementationOnce(() => {
            void context.handler.execute({ ...context.command, lineId: 'newest', text: 'Newest', voice: 'newest.wav' });
            context.clips[0].complete({ reason: 'stopped' });
        });
        await context.handler.execute({ ...context.command, lineId: 'older', text: 'Older', voice: 'older.wav' }); await settle();
        expect(context.state.system.dialogue?.text).toBe('Newest');
        expect(context.playVoiceLine.mock.calls.map(([url]) => url)).toEqual(['line.wav', 'newest.wav']);
        expect(context.clips[1].state).toBe('playing');
        context.flow.destroy();
    });

    it('stops retained audio when skip-all reveals a currently typing unvoiced line', async () => {
        const context = fixture({ assetUrl: 'line.wav', onAdvance: 'continue' });
        await context.handler.execute(context.command); await settle();
        let reveal: (() => void) | undefined;
        vi.spyOn(TypewriterController.prototype, 'run').mockImplementationOnce(() => new Promise<void>(done => { reveal = done; }));
        const pending = context.handler.execute({ ...context.command, instant: false, lineId: 'typing', text: 'Typing', voice: undefined });
        try {
            await settle(); expect(context.handler.getReadSnapshot()?.revealed).toBe(false);
            context.handler.setSkipMode('all');
            expect(context.clips[0].stop).toHaveBeenCalledTimes(1);
        } finally { reveal?.(); await pending; await settle(); context.flow.destroy(); }
    });

    it('read/all skip cuts a current voice wait and never waits for its natural completion', async () => {
        const context = fixture();
        context.handler.setAutoAdvanceDelay(100);
        context.flow.start();
        await settle();
        context.handler.setSkipMode('all');
        await settle();
        expect(context.clips[0].stop).toHaveBeenCalledTimes(1);
        expect(context.execute).toHaveBeenCalledTimes(1);
        context.flow.destroy();
    });
});
