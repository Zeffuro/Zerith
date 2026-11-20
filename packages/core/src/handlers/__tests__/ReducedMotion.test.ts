import { Sprite, Texture } from 'pixi.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { IAnimationManager } from '../../interfaces/managers';

import { FlowManager } from '../../managers/FlowManager';
import { SceneManager } from '../../managers/SceneManager';
import { builtinCheckpointSupport, registerBuiltinCheckpointHandlers } from '../../runtime/builtinCheckpointSupport';
import { ReducedMotionPreference } from '../../runtime/reducedMotion';
import { createAssetManagerMock, createDisplayManagerMock, createEventBusMock, createLoggerMock, createStateManagerMock } from '../../test-utils/audioHarness';
import { CameraHandler } from '../CameraHandler';
import { DialogueRenderer } from '../dialogue/DialogueRenderer';
import { TypewriterController } from '../dialogue/TypewriterController';
import { FlashHandler } from '../FlashHandler';
import { ShakeHandler } from '../ShakeHandler';
import { SpriteAnimator } from '../sprite/SpriteAnimator';
import { animateSpriteFrames } from '../sprite/SpriteOperationSet';
import { TransitionHandler } from '../TransitionHandler';
import { WeatherHandler } from '../WeatherHandler';

afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

describe('reduced motion in presentation', () => {
    it('suppresses new flashes and shakes, and releases live effects with waiting callers', async () => {
        const motion = new ReducedMotionPreference(true);
        const { animations, to } = animationFixture();
        const display = createDisplayManagerMock();
        const flash = new FlashHandler(animations, display, motion);
        const shake = new ShakeHandler(animations, display, motion);
        const flashCommand = { type: 'flash', wait: true } as const;
        const shakeCommand = { type: 'shake', wait: true } as const;
        await Promise.all([flash.execute(flashCommand), shake.execute(shakeCommand)]);
        expect(to).not.toHaveBeenCalled();

        motion.set(false);
        const flashing = flash.execute(flashCommand);
        const shaking = shake.execute(shakeCommand);
        const [[, flashTween], [offset, shakeTween]] = to.mock.calls;
        Object.assign(offset, { x: 10, y: 10 });
        shakeTween.onUpdate?.();
        expect(display.layers.overlay.children).toHaveLength(1);
        expect(display.layers.background.x).toBe(10);

        motion.set(true);
        await Promise.all([flashing, shaking]);
        flashTween.onUpdate?.();
        shakeTween.onUpdate?.();
        expect(display.layers.overlay.children).toHaveLength(0);
        expect(display.layers.background.x).toBe(0);
        flash.destroy();
        shake.destroy();
    });

    it('keeps a fade final state after live suppression and restores saved opacity without animation', async () => {
        const { animations, to } = animationFixture();
        const motion = new ReducedMotionPreference();
        const display = createDisplayManagerMock();
        const state = createStateManagerMock();
        const transition = new TransitionHandler(animations, display, state, undefined, motion);
        const events = createEventBusMock();
        const logger = createLoggerMock();
        const scenes = new SceneManager({ assets: createAssetManagerMock(), events, logger });
        const flow = new FlowManager({ events, handlers: new Map(), logger, scenes });
        registerBuiltinCheckpointHandlers([transition]);
        flow.registerHandler(transition);
        const fading = transition.execute({ action: 'fade_out', type: 'transition' });
        expect(builtinCheckpointSupport(flow)).toBeUndefined();
        motion.set(true);
        await fading;
        const [[tween, config]] = to.mock.calls;
        Object.assign(tween, { alpha: 0.4 });
        config.onUpdate?.();
        expect(display.layers.overlay.children[0].alpha).toBe(1);
        expect(state.system.fadeAlpha).toBe(1);
        await transition.execute({ action: 'fade_in', type: 'transition' });
        expect(state.system.fadeAlpha).toBe(0);
        transition.restoreSystem({ ...state.system, fadeAlpha: 0.4 });
        expect(display.layers.overlay.children[0].alpha).toBe(0.4);
        expect(to).toHaveBeenCalledOnce();
        transition.destroy();
    });

    it('holds static camera framing through the rest of a cue once motion is reduced', async () => {
        const { animations, to } = animationFixture();
        const motion = new ReducedMotionPreference();
        const display = createDisplayManagerMock();
        const camera = new CameraHandler(animations, display, motion);
        const framing = camera.execute({ duration: 200, hold: 100, type: 'camera', zoom: 2 });
        const [[clock, config]] = to.mock.calls;
        Object.assign(clock, { elapsed: 100 });
        config.onUpdate?.();
        expect(display.layers.background.scale.x).toBe(1.5);
        motion.set(true);
        expect(display.layers.background.scale.x).toBe(2);
        motion.set(false);
        Object.assign(clock, { elapsed: 400 });
        config.onUpdate?.();
        expect(display.layers.background.scale.x).toBe(2);
        camera.reset();
        await framing;
        expect(display.layers.background.scale.x).toBe(1);
    });

    it('freezes weather, settles active fades and resumes only retained effects', () => {
        const frames = frameFixture();
        const motion = new ReducedMotionPreference(true);
        const display = createDisplayManagerMock();
        const state = createStateManagerMock();
        const weather = new WeatherHandler(display, state, createEventBusMock(), motion);
        weather.execute({ density: 1, fadeIn: 1000, id: 'first', type: 'weather' });
        expect(frames.callbacks.size).toBe(0);
        const [first] = display.layers.foregroundEffects.children;
        expect(first.alpha).toBe(1);
        motion.set(false);
        weather.execute({ density: 1, fadeIn: 1000, id: 'second', type: 'weather' });
        const second = display.layers.foregroundEffects.children[1];
        const stale = [...frames.callbacks.values()];
        weather.execute({ action: 'stop', fadeOut: 1000, id: 'first', type: 'weather' });

        motion.set(true);
        expect(first.destroyed).toBe(true);
        expect(second.alpha).toBe(1);
        expect(weather.hasPendingFiniteEffects()).toBe(false);
        expect(Object.keys(state.system.weather)).toEqual(['second']);
        expect(frames.callbacks.size).toBe(0);
        motion.set(false);
        expect(frames.callbacks.size).toBe(1);
        for (const callback of stale) callback(performance.now() + 1000);
        expect(frames.callbacks.size).toBe(1);
        weather.destroy();
        expect(frames.callbacks.size).toBe(0);
    });

    it('settles sprite geometry in place and freezes loops until motion resumes', async () => {
        const frames = frameFixture();
        const motion = new ReducedMotionPreference();
        const progress = vi.fn();
        const moving = animateSpriteFrames(1000, progress, new AbortController().signal, () => true, motion);
        const [staleMove] = frames.callbacks.values();
        motion.set(true);
        await moving;
        staleMove(performance.now() + 2000);
        expect(progress.mock.calls).toEqual([[1]]);

        const animator = new SpriteAnimator(motion);
        const sprite = new Sprite();
        const options = { id: 'talker', loop: true, speed: 10, sprite, textures: [Texture.EMPTY, Texture.WHITE], wait: false };
        await animator.runAnimation(options);
        expect(sprite.texture).toBe(Texture.EMPTY);
        expect(frames.callbacks.size).toBe(0);
        motion.set(false);
        frames.tick(performance.now() + 1000);
        expect(sprite.texture).toBe(Texture.WHITE);
        motion.set(true);
        expect(frames.callbacks.size).toBe(0);
        expect(sprite.texture).toBe(Texture.WHITE);
        animator.stopAllAnimations();
        motion.set(false);
        expect(frames.callbacks.size).toBe(0);
        sprite.destroy();
    });

    it('completes an active finite sprite animation exactly once at its final frame', async () => {
        const frames = frameFixture();
        const motion = new ReducedMotionPreference();
        const animator = new SpriteAnimator(motion);
        const sprite = new Sprite();
        const completed = vi.fn();
        const animation = animator.runAnimation({ completed, id: 'cut-in', loop: false, speed: 10, sprite, textures: [Texture.EMPTY, Texture.WHITE], wait: true });
        const [staleFrame] = frames.callbacks.values();
        expect(animator.hasPendingFiniteEffects()).toBe(true);
        motion.set(true);
        await animation;
        staleFrame(performance.now() + 1000);
        expect(completed).toHaveBeenCalledOnce();
        expect(sprite.texture).toBe(Texture.WHITE);
        expect(animator.hasPendingFiniteEffects()).toBe(false);
        expect(frames.callbacks.size).toBe(0);
        sprite.destroy();
    });

    it('reveals ongoing text immediately while keeping the inline input prompt active', async () => {
        vi.useFakeTimers();
        const motionPreference = new ReducedMotionPreference();
        const setMessageText = vi.fn();
        let advance!: () => void;
        const waitForPromptInput = vi.fn(() => new Promise<void>(resolve => { advance = resolve; }));
        const reading = new TypewriterController().run({
            consumeSkip: () => false,
            createPromptBlinker: () => ({ destroy: vi.fn() }),
            getMessageText: () => '',
            initialSpeed: 1000,
            motionPreference,
            playVoice: vi.fn(),
            setMessageText,
            signal: new AbortController().signal,
            tokens: [{ type: 'text', val: 'Hello' }, { type: 'prompt' }, { type: 'text', val: ' again' }],
            waitForPromptInput,
        });
        expect(setMessageText.mock.calls).toEqual([['H']]);
        motionPreference.set(true);
        await vi.advanceTimersByTimeAsync(0);
        expect(setMessageText.mock.calls).toEqual([['H'], ['Hello']]);
        expect(waitForPromptInput).toHaveBeenCalledOnce();
        advance();
        await reading;
        expect(setMessageText).toHaveBeenLastCalledWith('Hello again');
    });

    it('keeps a static prompt marker inside the resized panel and releases its tween on destroy', () => {
        const { animations, killTweensOf, to } = animationFixture();
        const motion = new ReducedMotionPreference(true);
        let refresh!: () => void;
        const releaseViewport = vi.fn();
        const display = createDisplayManagerMock({ subscribeViewport: callback => { refresh = callback; return releaseViewport; } });
        const renderer = new DialogueRenderer({}, animations, display, createAssetManagerMock());
        renderer.ensureUI();
        const prompt = renderer.createPromptBlinker(motion);
        const marker = display.layers.ui.children[0].children.at(-1)!;
        expect(marker.alpha).toBe(1);
        expect(to).not.toHaveBeenCalled();
        Object.assign(display, { height: 450, width: 500 });
        refresh();
        expect(marker.x + marker.width).toBeLessThan(500);
        expect(marker.y + marker.height).toBeLessThan(450);
        motion.set(false);
        expect(to).toHaveBeenCalledWith(marker, expect.objectContaining({ repeat: -1 }));
        renderer.destroy();
        expect(killTweensOf).toHaveBeenCalledWith(marker);
        expect(releaseViewport).toHaveBeenCalledOnce();
        expect(marker.destroyed).toBe(true);
        motion.set(true);
        motion.set(false);
        expect(to).toHaveBeenCalledOnce();
        prompt.destroy();
    });
});

function animationFixture() {
    const to = vi.fn<(target: object, config: { onUpdate?: () => void }) => Promise<void>>(() => new Promise(() => {}));
    const killTweensOf = vi.fn();
    const set = vi.fn((targets: object[], values: object) => {
        for (const target of targets) Object.assign(target, values);
    });
    return { animations: { killTweensOf, set, to } as unknown as IAnimationManager, killTweensOf, to };
}

function frameFixture() {
    let id = 0;
    const callbacks = new Map<number, FrameRequestCallback>();
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callbacks.set(++id, callback); return id; });
    vi.stubGlobal('cancelAnimationFrame', (frame: number) => { callbacks.delete(frame); });
    return { callbacks, tick: (time: number) => {
        const pending = [...callbacks.values()];
        callbacks.clear();
        for (const callback of pending) callback(time);
    } };
}
