import { afterEach, describe, expect, it, vi } from 'vitest';

import type { SpriteCommand } from '../SpriteHandler';

import { EventBus } from '../../managers/EventBus';
import { FlowManager } from '../../managers/FlowManager';
import { SceneManager } from '../../managers/SceneManager';
import { presentationExecutionSignal } from '../../runtime/presentationExecution';
import { createAssetManagerMock, createAudioManagerMock, createDisplayManagerMock, createLoggerMock, createStateManagerMock } from '../../test-utils/audioHarness';
import { waitForAbortableDelay } from '../../utils/AsyncHelpers';
import { type DialogueCommand, DialogueHandler } from '../DialogueHandler';

async function fixture(presentation: DialogueCommand['presentation'], text = 'On cue.', instant = true) {
    const command: DialogueCommand = {
        expressionRef: 'ada.neutral', instant, lineId: 'dialogue.ada', presentation, speaker: 'ada', text, type: 'dialogue',
    };
    const events = new EventBus();
    const logger = createLoggerMock();
    const scenes = new SceneManager({ assets: { preloadSceneAssets: () => Promise.resolve() }, events, logger });
    scenes.loadOwnedContent({ intro: [command, { duration: 1, type: 'wait' }] });
    await scenes.jumpToScene('intro');
    const flow = new FlowManager({ events, handlers: new Map(), logger, scenes });
    const state = createStateManagerMock();
    state.system.sprites.ada = { pose: 'neutral' };
    const history = { push: vi.fn() };
    const calls: string[] = [];
    const dialogue = new DialogueHandler(
        createAssetManagerMock(), {} as never, createAudioManagerMock(), createDisplayManagerMock(),
        events, flow, history as never, logger, state,
        { characters: { ada: { displayName: 'Ada', name: 'ada', poses: { close: '/close.png', neutral: '/neutral.png', open: '/open.png' }, talkAnimation: 'default' } }, typewriterSpeed: 0 },
    );
    const next = vi.fn();
    let soundSignal: AbortSignal | undefined;
    flow.registerHandlers([
        dialogue,
        { execute: (sprite: SpriteCommand) => {
            calls.push(sprite.animation ?? sprite.pose ?? sprite.action);
            state.system.sprites.ada = { animation: sprite.animation, pose: sprite.pose ?? state.system.sprites.ada.pose };
        }, type: 'sprite' },
        { execute: (_cue, context) => {
            calls.push('camera');
            return waitForAbortableDelay(90, presentationExecutionSignal(context)!);
        }, type: 'camera' },
        { execute: () => { calls.push('flash'); }, type: 'flash' },
        { execute: (_effect, context) => { soundSignal = presentationExecutionSignal(context); }, type: 'sfx' },
        { autoNext: true, execute: next, type: 'wait' },
    ]);
    return { calls, flow, history, next, soundSignal: () => soundSignal, state };
}

describe('dialogue presentation', () => {
    afterEach(() => vi.useRealTimers());

    it('plays ordered timed cues and settles only after its closing pose', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
        const { calls, flow, history, next, state } = await fixture({
            cues: [{ at: 115, effect: { type: 'flash' } }, { at: 80, effect: { type: 'camera', zoom: 2 } }],
            endPose: 'ada.close', startPose: 'ada.open', talkAnimation: 'speaking',
        });
        flow.start();
        await vi.advanceTimersByTimeAsync(79);
        expect(calls).toEqual(['open', 'speaking', 'open']);
        expect(state.system.dialogue?.text).toBe('On cue.');
        expect(flow.currentPresentationSettled).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        expect(calls.at(-1)).toBe('camera');
        await vi.advanceTimersByTimeAsync(90);
        expect(calls.slice(-3)).toEqual(['camera', 'flash', 'close']);
        expect(state.system.sprites.ada.pose).toBe('close');
        expect(flow.currentPresentationSettled).toBe(true);
        expect(history.push).toHaveBeenCalledOnce();
        await flow.playNext();
        expect(next).toHaveBeenCalledOnce();
        flow.destroy();
    });

    it('skips a pending cue after reveal and still applies the closing pose', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
        const { calls, flow, next } = await fixture({
            cues: [{ at: 2000, effect: { type: 'flash' } }], endPose: 'ada.close', talkAnimation: false,
        });
        flow.start();
        await vi.advanceTimersByTimeAsync(50);
        expect(calls).toEqual(['neutral']);
        flow.requestSkip();
        await vi.advanceTimersByTimeAsync(0);
        expect(flow.currentPresentationSettled).toBe(true);
        expect(calls).toEqual(['neutral', 'close']);
        await flow.playNext();
        expect(next).toHaveBeenCalledOnce();
        await vi.advanceTimersByTimeAsync(2000);
        expect(calls).not.toContain('flash');
        flow.destroy();
    });

    it('retires a delayed cue when Flow stops without applying the closing pose', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
        const { calls, flow } = await fixture({
            cues: [{ at: 2000, effect: { type: 'flash' } }], endPose: 'ada.close', talkAnimation: false,
        });
        flow.start();
        await vi.advanceTimersByTimeAsync(50);
        flow.stop();
        await vi.advanceTimersByTimeAsync(2100);
        expect(calls).toEqual(['neutral']);
        expect(vi.getTimerCount()).toBe(0);
        flow.destroy();
    });

    it('fast-forwards an inline wait and stops a sound already launched by the last cue', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
        const { calls, flow, soundSignal } = await fixture({
            cues: [{ at: 0, effect: { assetUrl: '/assets/beat.wav', type: 'sfx' } }], endPose: 'ada.close', talkAnimation: false,
        }, 'Wait{wait:10000} here.', false);
        flow.start();
        await vi.advanceTimersByTimeAsync(30);
        expect(flow.currentPresentationSettled).toBe(false);
        expect(soundSignal()?.aborted).toBe(false);
        flow.requestSkip();
        await vi.advanceTimersByTimeAsync(0);
        expect(soundSignal()?.aborted).toBe(true);
        expect(flow.currentPresentationSettled).toBe(true);
        expect(calls).toEqual(['neutral', 'close']);
        flow.destroy();
    });
});
