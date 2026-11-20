import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { BaseCommand } from '../../types';

import { EventBus } from '../../managers/EventBus';
import { FlowManager } from '../../managers/FlowManager';
import { HistoryManager } from '../../managers/HistoryManager';
import { ReadProgressManager } from '../../managers/ReadProgressManager';
import { SceneManager } from '../../managers/SceneManager';
import { createAssetManagerMock, createAudioManagerMock, createDisplayManagerMock, createLoggerMock, createStateManagerMock } from '../../test-utils/audioHarness';
import { DialogueRenderer } from '../dialogue/DialogueRenderer';
import { TypewriterController } from '../dialogue/TypewriterController';
import { DialogueHandler } from '../DialogueHandler';

async function fixture(script: BaseCommand[] = []) {
    const events = new EventBus();
    const assets = createAssetManagerMock();
    const logger = createLoggerMock();
    const scenes = new SceneManager({ assets, events, logger });
    scenes.loadScenes({ intro: script });
    await scenes.jumpToScene('intro');
    const flow = new FlowManager({ events, handlers: new Map(), logger, scenes });
    const progress = new ReadProgressManager();
    const state = createStateManagerMock();
    const history = new HistoryManager();
    const handler = new DialogueHandler(assets, {} as never, createAudioManagerMock(), createDisplayManagerMock(), events,
        flow, history, logger, state, { authoredRead: false, readNamespace: () => scenes.currentSceneName, readProgress: progress, typewriterSpeed: 0 });
    flow.registerHandler(handler);
    events.on('choice:shown', () => handler.setSkipMode(undefined));
    return { events, flow, handler, history, progress, scenes, state };
}

const line = (lineId: string, text = lineId): BaseCommand => ({ instant: true, lineId, speaker: '', text, type: 'dialogue' });

describe('explicit legacy dialogue read progress integration', () => {
    beforeEach(() => {
        vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1));
        vi.stubGlobal('cancelAnimationFrame', vi.fn());
        vi.spyOn(DialogueRenderer.prototype, 'createPromptBlinker').mockReturnValue({ destroy: vi.fn() });
    });
    afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

    it('reports the owned revealed presentation before its auto delay finishes', async () => {
        const context = await fixture([line('opening')]);
        const settled = vi.fn(() => {
            expect(context.flow.currentPresentationSettled).toBe(true);
            expect(context.flow.isBusy).toBe(true);
            expect(context.progress.hasRead('opening', 'intro')).toBe(true);
            expect(context.history.length).toBe(1);
        });
        context.events.on('flow:presentation_settled', settled);
        context.handler.setAutoAdvanceDelay(10_000);
        context.flow.start();
        await vi.waitFor(() => expect(settled).toHaveBeenCalledOnce());
        context.flow.destroy();
    });

    it('does not publish settlement for a cancelled typewriter', async () => {
        const context = await fixture([{ lineId: 'cancelled', speaker: '', text: 'Old', type: 'dialogue' }]);
        let finish!: () => void;
        vi.spyOn(TypewriterController.prototype, 'run').mockImplementation(() => new Promise(resolve => { finish = resolve; }));
        const settled = vi.fn(); context.events.on('flow:presentation_settled', settled);
        context.flow.start();
        await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
        context.flow.destroy(); finish();
        for (let index = 0; index < 20; index++) await Promise.resolve();
        expect(settled).not.toHaveBeenCalled();
        expect(context.progress.hasRead('cancelled', 'intro')).toBe(false);
    });

    it('records read status before reveal and keeps unidentified backlog entries unknown', async () => {
        const context = await fixture();
        const command = { instant: true, lineId: 'opening', speaker: '', text: 'Opening', type: 'dialogue' as const };
        await context.handler.execute(command);
        await context.handler.execute(command);
        await context.handler.execute({ instant: true, speaker: '', text: 'No ID', type: 'dialogue' });
        expect(context.history.getAll().map(entry => entry.readState)).toEqual([
            { lineId: 'opening', namespace: 'intro', wasRead: false },
            { lineId: 'opening', namespace: 'intro', wasRead: true }, undefined,
        ]);
        context.flow.destroy();
    });

    it('marks visible hidden-history dialogue but does not invent an ID', async () => {
        const context = await fixture();
        await context.handler.execute({ backlogVisibility: 'hide', instant: true, lineId: 'hidden', speaker: '', text: 'Seen', type: 'dialogue' });
        expect(context.progress.hasRead('hidden', 'intro')).toBe(true);
        await context.handler.execute({ instant: true, speaker: '', text: 'No ID', type: 'dialogue' });
        expect(context.progress.getAll()).toHaveLength(1);
        context.flow.destroy();
    });

    it('never counts a reset or superseded typewriter completion as read', async () => {
        const context = await fixture();
        let finish!: () => void;
        vi.spyOn(TypewriterController.prototype, 'run').mockImplementation(() => new Promise(resolve => { finish = resolve; }));
        const old = context.handler.execute({ lineId: 'cancelled', speaker: '', text: 'Old', type: 'dialogue' });
        await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
        context.handler.reset();
        await context.handler.execute({ instant: true, lineId: 'current', speaker: '', text: 'Current', type: 'dialogue' });
        finish();
        await old;
        expect(context.progress.getAll()).toEqual([{ lineId: 'current', namespace: 'intro' }]);
        context.flow.destroy();
    });

    it('automatically skips read lines and stops at the first unread line until explicitly restarted', async () => {
        const context = await fixture([line('old'), line('new'), line('after')]);
        context.progress.markRead('old', 'intro');
        context.progress.markRead('after', 'intro');
        context.handler.setSkipMode('read');
        context.flow.start();
        await vi.waitFor(() => expect(context.state.system.dialogue?.text).toBe('new'));
        await vi.waitFor(() => expect(context.flow.isBusy).toBe(false));
        expect(context.scenes.currentIndex).toBe(2);
        expect(context.handler.getSkipMode()).toBeUndefined();
        expect(context.progress.hasRead('new', 'intro')).toBe(true);
        context.handler.setSkipMode('read');
        await vi.waitFor(() => expect(context.state.system.dialogue?.text).toBe('after'));
        context.flow.destroy();
    });

    it('skip all bypasses inline prompts but stops at choices and cannot be rearmed while choosing', async () => {
        const context = await fixture([line('first', '{p}Prompt'), { options: [], type: 'choice' }, line('last')]);
        context.flow.registerHandler({ autoNext: false, execute: () => { context.events.emit('choice:shown', 0); }, type: 'choice' });
        context.handler.setSkipMode('all');
        context.flow.start();
        await vi.waitFor(() => expect(context.flow.currentInteraction).toBe('choice'));
        expect(context.handler.getSkipMode()).toBeUndefined();
        context.handler.setSkipMode('all');
        expect(context.handler.getSkipMode()).toBeUndefined();
        expect(context.scenes.currentIndex).toBe(2);
        context.flow.destroy();
    });

    it('continuous skip activated before an upcoming prompt cannot lose its confirmation event', async () => {
        vi.useFakeTimers();
        const context = await fixture();
        const playing = context.handler.execute({ lineId: 'prompt', speaker: '', text: 'Before{wait:1000}{p}After', type: 'dialogue' });
        for (let index = 0; index < 10; index++) await Promise.resolve();
        context.handler.setSkipMode('all');
        await vi.advanceTimersByTimeAsync(1050);
        await playing;
        expect(context.progress.hasRead('prompt', 'intro')).toBe(true);
        expect(context.handler.getReadSnapshot()?.revealed).toBe(true);
        context.flow.destroy();
    });

    it('continuous skip releases an already waiting prompt', async () => {
        const context = await fixture();
        const on = vi.spyOn(context.events, 'on');
        const playing = context.handler.execute({ lineId: 'prompt', speaker: '', text: 'Before{p}After', type: 'dialogue' });
        await vi.waitFor(() => expect(on).toHaveBeenCalledWith('input:confirm', expect.any(Function)));
        context.handler.setSkipMode('all');
        await playing;
        expect(context.progress.hasRead('prompt', 'intro')).toBe(true);
        context.flow.destroy();
    });
});
