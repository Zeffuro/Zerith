import { Text } from 'pixi.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { IAnimationManager } from '../../interfaces/managers';
import type { BaseCommand } from '../../types';

import { EventBus } from '../../managers/EventBus';
import { FlowManager } from '../../managers/FlowManager';
import { SceneManager } from '../../managers/SceneManager';
import { runGeneratedCommand } from '../../runtime/commandProvenance';
import { commitJointModelRestore, prepareJointModelRestore } from '../../runtime/jointModelRestore';
import { presentationExecutionSignal } from '../../runtime/presentationExecution';
import { createDisplayManagerMock, createLoggerMock } from '../../test-utils/audioHarness';
import { createFlowManagerHarness } from '../../test-utils/flowManagerHarness';
import { DefaultTheme } from '../../utils/Theme';
import { CameraHandler } from '../CameraHandler';
import { ScreenTextHandler } from '../ScreenTextHandler';

type CameraTween = { duration: number; elapsed: number; onUpdate?: () => void };

const worldLayers = ['background', 'backgroundEffects', 'sprites', 'foregroundEffects'];
const screenText = { text: 'Hello {name}', type: 'screen_text' as const };

afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
});

describe('camera', () => {
    it('clamps focal position, holds, and reverses while preserving shake and the original transforms', async () => {
        const { animation, finish, seek, to } = cameraAnimation();
        const display = createDisplayManagerMock();
        const { background, sprites, ui } = display.layers;
        const handler = new CameraHandler(animation, display, () => false);
        sprites.pivot.set(11, 24);
        sprites.scale.set(2, 3);
        ui.position.set(7, 11);

        const pending = handler.execute({ duration: 200, hold: 100, motion: 'linear', type: 'camera', xRatio: 0, yRatio: 1, zoom: 2 });
        expect(to).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ duration: 0.5 }));
        seek(100);
        expect(background.scale.x).toBe(1.5);
        expect(background.pivot.y).toBe(200);
        seek(220);
        for (const name of worldLayers.filter(name => name !== 'sprites')) {
            expect(display.layers[name].scale.x).toBe(2);
            expect(display.layers[name].pivot.y).toBe(300);
        }
        expect(sprites.scale.y).toBe(6);
        expect(sprites.pivot.y).toBe(124);
        expect(display.layers.overlay.scale.x).toBe(1);
        expect(ui.x).toBe(7);
        background.position.set(3, -7);
        seek(280);
        expect(background.pivot.y).toBe(300);
        expect(background.y).toBe(-7);
        seek(400);
        expect(background.scale.x).toBe(1.5);
        expect(background.pivot.y).toBe(200);
        finish();
        await pending;
        expect(background.position.x).toBe(3);
        expect(background.pivot.y).toBe(0);
        expect(sprites.scale.y).toBe(3);
        expect(sprites.pivot.x).toBe(11);
        expect(sprites.pivot.y).toBe(24);
    });

    it('uses a static target with reduced motion and restores it on stop while suspended', async () => {
        const { animation, killTweensOf, to } = cameraAnimation();
        const display = createDisplayManagerMock();
        const handler = new CameraHandler(animation, display, () => true);
        const { flow } = createFlowManagerHarness([]);
        flow.registerHandler(handler);
        const pending = flow.runCommand({ hold: 250, type: 'camera', zoom: 2 });
        expect(display.layers.background.scale.x).toBe(2);
        expect(to).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ duration: 0.95, onUpdate: undefined }));
        const resume = flow.acquireSuspension();
        flow.stop();
        expect(display.layers.background.scale.x).toBe(1);
        await pending;
        expect(killTweensOf).toHaveBeenCalledOnce();
        resume();
        flow.destroy();
    });

    it('restores the camera framing when a parent cue is cancelled while Flow is suspended', async () => {
        const { animation, killTweensOf } = cameraAnimation();
        const display = createDisplayManagerMock(), line = new AbortController();
        const { flow } = createFlowManagerHarness([]);
        flow.registerHandler(new CameraHandler(animation, display, () => true));
        const pending = runGeneratedCommand(flow, { type: 'camera', zoom: 2 }, undefined, 'dialogue-cue', line.signal);
        const resume = flow.acquireSuspension();
        try {
            expect(display.layers.background.scale.x).toBe(2);
            line.abort(); await pending;
            expect(display.layers.background.scale.x).toBe(1);
            expect(killTweensOf).toHaveBeenCalledOnce();
        } finally { resume(); flow.destroy(); }
    });

    it('settles a cancelled animation and ignores its stale updates', async () => {
        const { animation, seek } = cameraAnimation();
        const display = createDisplayManagerMock();
        const handler = new CameraHandler(animation, display, () => false);
        const pending = handler.execute({ duration: 400, type: 'camera', zoom: 2 });
        seek(100);
        expect(display.layers.background.scale.x).toBe(1.15625);
        handler.destroy();
        await pending;
        seek(400);
        expect(display.layers.background.scale.x).toBe(1);
        expect(display.layers.background.pivot.x).toBe(0);
    });

    it('keeps the newest framing when killing an old tween synchronously starts another shot', async () => {
        const { animation, killTweensOf, to } = cameraAnimation();
        const display = createDisplayManagerMock();
        const handler = new CameraHandler(animation, display, () => true);
        const { flow } = createFlowManagerHarness([]);
        flow.registerHandler(handler);
        const first = flow.runCommand({ type: 'camera', zoom: 2 });
        let newest: Promise<void> | undefined;
        killTweensOf.mockImplementationOnce(() => {
            newest = flow.runCommand({ type: 'camera', zoom: 3 });
        });
        const superseded = flow.runCommand({ type: 'camera', zoom: 4 });
        expect(display.layers.background.scale.x).toBe(3);
        expect(to).toHaveBeenCalledTimes(2);
        flow.stop();
        await Promise.all([first, superseded, newest]);
        expect(display.layers.background.scale.x).toBe(1);
        flow.destroy();
    });

    it('retires only the displaced camera dispatch before the new handler takes its baseline', async () => {
        vi.useFakeTimers();
        const { display, handler: screen } = screenTextFixture();
        const old = cameraAnimation(), replacement = cameraAnimation();
        const original = new CameraHandler(old.animation, display, () => true);
        const incoming = new CameraHandler(replacement.animation, display, () => true);
        const destroy = vi.spyOn(original, 'destroy');
        const { flow } = createFlowManagerHarness([]);
        flow.registerHandlers([original, screen]);
        const text = flow.runCommand(screenText);
        const oldShot = flow.runCommand({ type: 'camera', zoom: 2 });
        let newShot: Promise<void> | undefined;
        old.killTweensOf.mockImplementationOnce(() => {
            expect(flow.getHandler('camera')).toBe(incoming);
            newShot = flow.runCommand({ type: 'camera', zoom: 3 });
        });
        flow.registerHandler(incoming);
        expect(display.layers.background.scale.x).toBe(3);
        expect(destroy).not.toHaveBeenCalled();
        expect(display.layers.ui.children).toHaveLength(1);
        await flow.unregisterHandler('camera', { destroy: false });
        expect(display.layers.background.scale.x).toBe(1);
        expect(display.layers.ui.children).toHaveLength(1);
        flow.destroy();
        await Promise.all([oldShot, newShot, text]);
        expect(vi.getTimerCount()).toBe(0);
    });
});

describe('screen text', () => {
    it.each([{ style: 'card', y: 300 }, { style: 'title', y: 162 }, { style: 'caption', y: 498 }] as const)(
        'blocks for the authored duration and renders plain $style text with interpolation and the locale font', async ({ style, y }) => {
            vi.useFakeTimers();
            const { announce, display, handler } = screenTextFixture();
            const settled = vi.fn();
            const pending = handler.execute({ ...screenText, duration: 90, style }).then(settled);
            const [panel] = display.layers.ui.children;
            const label = panel.children[1] as Text;
            expect(panel.y).toBe(y);
            expect(label.text).toBe('Hello <Aria>');
            expect(label.style.fontFamily).toBe('Locale Font');
            expect(announce).toHaveBeenCalledWith('Hello <Aria>');
            await vi.advanceTimersByTimeAsync(89);
            expect(settled).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(1);
            await pending;
            expect(display.layers.ui.children).toHaveLength(0);
            expect(panel.destroyed).toBe(true);
        },
    );

    it('resets the active text during suspension and leaves other UI intact', async () => {
        vi.useFakeTimers();
        const { display, handler } = screenTextFixture();
        const { flow } = createFlowManagerHarness([]);
        flow.registerHandler(handler);
        const pending = flow.runCommand(screenText);
        const resume = flow.acquireSuspension();
        const existing = new Text({ text: 'Other UI' });
        display.layers.ui.addChild(existing);
        flow.reset();
        expect(display.layers.ui.children).toEqual([existing]);
        await pending;
        expect(vi.getTimerCount()).toBe(0);
        resume();
        flow.destroy();
    });

    it('keeps only the newest panel when a destroyed listener synchronously runs another command', async () => {
        vi.useFakeTimers();
        const { announce, display, handler } = screenTextFixture();
        const { flow } = createFlowManagerHarness([]);
        flow.registerHandler(handler);
        const first = flow.runCommand({ ...screenText, text: 'First' });
        const [firstPanel] = display.layers.ui.children;
        let newest: Promise<void> | undefined;
        firstPanel.on('destroyed', () => {
            newest = flow.runCommand({ ...screenText, text: 'Newest' });
        });
        const superseded = flow.runCommand({ ...screenText, text: 'Superseded' });
        expect(display.layers.ui.children).toHaveLength(1);
        expect((display.layers.ui.children[0].children[1] as Text).text).toBe('Newest');
        expect(announce.mock.calls).toEqual([['First'], ['Newest']]);
        expect(vi.getTimerCount()).toBe(1);
        flow.stop();
        await Promise.all([first, superseded, newest]);
        expect(display.layers.ui.children).toHaveLength(0);
        expect(vi.getTimerCount()).toBe(0);
        flow.destroy();
    });

    it('retires direct timed effects after a successful public continuation restore only', async () => {
        vi.useFakeTimers();
        const { display, handler } = screenTextFixture();
        const { animation } = cameraAnimation();
        const { flow } = createFlowManagerHarness([]);
        flow.registerHandlers([new CameraHandler(animation, display, () => true), handler]);
        const camera = flow.runCommand({ type: 'camera', zoom: 2 });
        const text = flow.runCommand(screenText);
        const resume = flow.acquireSuspension();
        const continuation = { injectedCommands: [], nextIndex: 0, runtimeScript: [], sourceFingerprint: 'intro' };
        expect(() => flow.restoreSaveContinuation({ ...continuation, nextIndex: 1 })).toThrow('Save continuation cannot be restored.');
        expect(display.layers.background.scale.x).toBe(2);
        expect(display.layers.ui.children).toHaveLength(1);
        flow.restoreSaveContinuation(continuation);
        expect(display.layers.background.scale.x).toBe(1);
        expect(display.layers.ui.children).toHaveLength(0);
        await Promise.all([camera, text]);
        expect(vi.getTimerCount()).toBe(0);
        resume();
        flow.destroy();
    });

    it('retires old scene visuals only after a jump commits, before scene-loaded observers run', async () => {
        vi.useFakeTimers();
        const events = new EventBus(), logger = createLoggerMock();
        let finishCancelled: () => void;
        const scenes = new SceneManager({
            assets: { preloadSceneAssets: commands => {
                const content = commands[0].text;
                if (content === 'cancelled') return new Promise<void>(resolve => { finishCancelled = resolve; });
                if (content === 'failed') return Promise.reject(new Error('Missing asset'));
                return Promise.resolve();
            } },
            events,
            logger,
        });
        scenes.loadScenes(Object.fromEntries(['first', 'cancelled', 'failed', 'restored'].map(name =>
            [name, [{ ...screenText, text: name }]])));
        await scenes.jumpToScene('first');
        const flow = new FlowManager({ events, handlers: new Map(), logger, scenes });
        const { display, handler } = screenTextFixture();
        flow.registerHandler(handler);
        const previous = flow.runCommand(screenText);
        const [panel] = display.layers.ui.children;

        await expect(scenes.jumpToScene('failed')).rejects.toThrow('Missing asset');
        const cancelled = scenes.jumpToScene('cancelled');
        scenes.cancelSceneLoad();
        finishCancelled!();
        await cancelled;
        expect(scenes.currentSceneName).toBe('first');
        expect(display.layers.ui.children).toEqual([panel]);

        let next: Promise<void> | undefined;
        events.on('scene:loaded', () => {
            expect(scenes.currentSceneName).toBe('restored');
            expect(display.layers.ui.children).toHaveLength(0);
            next = flow.runCommand({ ...screenText, text: 'Next scene' });
        });
        await scenes.jumpToScene('restored');
        await previous;
        expect((display.layers.ui.children[0].children[1] as Text).text).toBe('Next scene');
        flow.destroy();
        await next;
        expect(vi.getTimerCount()).toBe(0);
    });

    it('retires display ownership after a direct SceneManager save restore', async () => {
        vi.useFakeTimers();
        const events = new EventBus(), logger = createLoggerMock();
        const scenes = new SceneManager({ assets: { preloadSceneAssets: () => Promise.resolve() }, events, logger });
        scenes.loadScenes({ first: [], restored: [] });
        await scenes.jumpToScene('first');
        const flow = new FlowManager({ events, handlers: new Map(), logger, scenes });
        const { display, handler } = screenTextFixture();
        flow.registerHandler(handler);
        const previous = flow.runCommand(screenText);
        const prepared = await scenes.prepareSaveRestore('restored', 0);
        expect(display.layers.ui.children).toHaveLength(1);
        scenes.commitSaveRestore(prepared);
        expect(display.layers.ui.children).toHaveLength(0);
        await previous;
        expect(vi.getTimerCount()).toBe(0);
        flow.destroy();
    });

    it('cancels after native joint adoption with no inline presentation callbacks', async () => {
        vi.useFakeTimers();
        const events = new EventBus(), logger = createLoggerMock();
        const scenes = new SceneManager({ assets: { preloadSceneAssets: () => Promise.resolve() }, events, logger });
        const dialogue: BaseCommand = { speaker: '', text: 'Restored', type: 'dialogue' };
        scenes.loadScenes({ first: [screenText], restored: [dialogue] });
        await scenes.jumpToScene('first');
        const flow = new FlowManager({ events, handlers: new Map(), logger, scenes });
        const { display, handler } = screenTextFixture();
        flow.registerHandler(handler);
        const pending = flow.runCommand(screenText);
        const [panel] = display.layers.ui.children;
        const destroy = vi.spyOn(panel, 'destroy');
        const resume = flow.acquireSuspension();
        const plan = await prepareJointModelRestore(scenes, flow, 'restored', 0);

        commitJointModelRestore(scenes, flow, plan);
        expect(destroy).not.toHaveBeenCalled();
        expect(scenes.currentSceneName).toBe('restored');
        await pending;
        expect(destroy).toHaveBeenCalledOnce();
        expect(display.layers.ui.children).toHaveLength(0);
        expect(vi.getTimerCount()).toBe(0);
        resume();
        flow.destroy();
    });

    it.each(['joint restore', 'same-scene commit', 'handler replacement'] as const)('retires a dialogue owner and its active cue after %s', async operation => {
        const events = new EventBus(), logger = createLoggerMock();
        const scenes = new SceneManager({ assets: { preloadSceneAssets: () => Promise.resolve() }, events, logger });
        const dialogue: BaseCommand = { presentation: {}, speaker: '', text: 'Old', type: 'dialogue' };
        scenes.loadScenes({ first: [dialogue], restored: [] });
        await scenes.jumpToScene('first');
        const flow = new FlowManager({ events, handlers: new Map(), logger, scenes });
        const onCueAbort = vi.fn(), onLineAbort = vi.fn();
        flow.registerHandler({ execute: (_command, context) => new Promise<void>(resolve => {
            presentationExecutionSignal(context)!.addEventListener('abort', () => { onCueAbort(); resolve(); }, { once: true });
        }), type: 'shake' });
        flow.registerHandler({ execute: (_command, context) => {
            const signal = presentationExecutionSignal(context)!;
            signal.addEventListener('abort', onLineAbort, { once: true });
            return runGeneratedCommand(flow, { type: 'shake', wait: true }, context, 'dialogue-cue', signal);
        }, type: 'dialogue' });
        try {
            const pending = flow.runCommand(dialogue);
            if (operation === 'joint restore') {
                const plan = await prepareJointModelRestore(scenes, flow, 'restored', 0);
                commitJointModelRestore(scenes, flow, plan);
                expect(scenes.currentSceneName).toBe('restored');
                expect(onLineAbort).not.toHaveBeenCalled();
                expect(onCueAbort).not.toHaveBeenCalled();
            } else if (operation === 'same-scene commit') {
                events.on('scene:loaded', () => { expect(onLineAbort).toHaveBeenCalledOnce(); expect(onCueAbort).toHaveBeenCalledOnce(); });
                await scenes.jumpToScene('first');
            } else {
                flow.registerHandler({ execute: () => {}, type: 'dialogue' });
            }
            await pending;
            expect(onLineAbort).toHaveBeenCalledOnce();
            expect(onCueAbort).toHaveBeenCalledOnce();
        } finally { flow.destroy(); }
    });
});

function cameraAnimation() {
    let clock!: { elapsed: number };
    let tween!: CameraTween;
    let complete!: () => void;
    const killTweensOf = vi.fn();
    const to = vi.fn((target: unknown, options: unknown) => {
        clock = target as typeof clock;
        tween = options as CameraTween;
        return new Promise<void>(resolve => { complete = resolve; });
    });
    return {
        animation: { killTweensOf, to } as unknown as IAnimationManager,
        finish: () => complete(),
        killTweensOf,
        seek: (time: number) => { clock.elapsed = time; tween.onUpdate?.(); },
        to,
    };
}

function screenTextFixture() {
    vi.spyOn(Text.prototype, 'width', 'get').mockReturnValue(132);
    vi.spyOn(Text.prototype, 'height', 'get').mockReturnValue(40);
    const display = createDisplayManagerMock();
    const announce = vi.fn();
    const handler = new ScreenTextHandler(display, {
        announce,
        font: () => 'Locale Font',
        interpolate: value => value.replace('{name}', '<Aria>'),
        theme: DefaultTheme,
    });
    return { announce, display, handler };
}
