import gsap from 'gsap';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { IAnimationManager, IFlowManager } from '../../interfaces/managers';

import { AnimationManager } from '../../managers/AnimationManager';
import { EventBus } from '../../managers/EventBus';
import { runGeneratedCommand } from '../../runtime/commandProvenance';
import { capturePresentationRestorers } from '../../runtime/presentationRestore';
import { capturePresentationRestoreOwners, isPresentationRestoreCurrent, retirePresentationRestoreOwners } from '../../runtime/presentationRestoreOwnership';
import { createDisplayManagerMock, createEventBusMock, createStateManagerMock } from '../../test-utils/audioHarness';
import { createFlowManagerHarness } from '../../test-utils/flowManagerHarness';
import { createDefaultSystemState } from '../../types';
import { ChoiceHandler } from '../ChoiceHandler';
import { FlashHandler } from '../FlashHandler';
import { ShakeHandler } from '../ShakeHandler';
import { WeatherHandler } from '../WeatherHandler';

function animationFixture() {
    const pending: { finish: () => void; target: Record<string, number>; variables: { onComplete?: () => void; onUpdate?: () => void } }[] = [];
    const killTweensOf = vi.fn(), set = vi.fn();
    const to = vi.fn((target: Record<string, number>, variables: { onComplete?: () => void; onUpdate?: () => void }) => new Promise<void>(resolve => {
        pending.push({ finish: () => { variables.onComplete?.(); resolve(); }, target, variables });
    }));
    return { animations: { killTweensOf, set, to } as unknown as IAnimationManager, killTweensOf, pending, set };
}

function choiceFixture() {
    const display = createDisplayManagerMock(), events = new EventBus();
    const flow = { completePresentation: vi.fn(), consumeSkip: vi.fn(), injectCommands: vi.fn() };
    const handler = new ChoiceHandler(display, events, flow as unknown as IFlowManager);
    const selected = vi.fn(); events.on('choice:selected', selected);
    return { display, events, flow, handler, selected };
}

describe('remaining native presentation retirement', () => {
    afterEach(() => vi.unstubAllGlobals());

    it('retires old choice input and pointer callbacks without inline renderer or event cleanup', async () => {
        const context = choiceFixture();
        const pending = context.handler.execute({ options: [{ commands: [{ type: 'wait' }], label: 'Old' }], type: 'choice' });
        const panel = context.display.layers.ui.children[0], button = panel.children[0];
        const destroy = vi.spyOn(panel, 'destroy'), off = vi.spyOn(context.events, 'off');
        retirePresentationRestoreOwners(capturePresentationRestoreOwners([context.handler]));
        expect(destroy).not.toHaveBeenCalled(); expect(off).not.toHaveBeenCalled();
        context.events.emit('input:choose', 0); context.events.emit('input:confirm'); context.events.emit('input:navigate', 'down');
        button.emit('pointerdown', { stopPropagation: vi.fn() } as never);
        expect(context.selected).not.toHaveBeenCalled(); expect(context.flow.completePresentation).not.toHaveBeenCalled();
        expect(context.flow.injectCommands).not.toHaveBeenCalled(); expect(destroy).not.toHaveBeenCalled();
        context.handler.reset(); await pending;
    });

    it('prevents an old confirmation frame consuming the restored input state', async () => {
        const frames: FrameRequestCallback[] = [];
        vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.push(callback); return frames.length; });
        const context = choiceFixture();
        const pending = context.handler.execute({ options: [{ label: 'Old' }], type: 'choice' });
        context.events.emit('input:choose', 0);
        retirePresentationRestoreOwners(capturePresentationRestoreOwners([context.handler]));
        frames.shift()!(0); await pending;
        expect(context.flow.consumeSkip).not.toHaveBeenCalled(); context.handler.destroy();
    });

    it.each(['complete', 'selected'])('stops choice continuation when %s callbacks restore models', async boundary => {
        const context = choiceFixture();
        const retire = () => retirePresentationRestoreOwners(capturePresentationRestoreOwners([context.handler]));
        if (boundary === 'complete') context.flow.completePresentation.mockImplementation(retire);
        else context.events.on('choice:selected', retire);
        const pending = context.handler.execute({ options: [{ commands: [{ type: 'wait' }], label: 'Old' }], type: 'choice' });
        context.events.emit('input:choose', 0); await pending;
        expect(context.flow.injectCommands).not.toHaveBeenCalled();
        if (boundary === 'complete') expect(context.selected).not.toHaveBeenCalled();
        context.handler.destroy();
    });

    it('allows the new choice after retirement while old callbacks remain inert', async () => {
        vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 1; });
        const context = choiceFixture();
        const old = context.handler.execute({ options: [{ label: 'Old' }], type: 'choice' });
        retirePresentationRestoreOwners(capturePresentationRestoreOwners([context.handler]));
        const next = context.handler.execute({ options: [{ label: 'Restored' }], type: 'choice' });
        context.events.emit('input:choose', 0); await Promise.all([old, next]);
        expect(context.selected).toHaveBeenCalledExactlyOnceWith(0, 'Restored'); context.handler.destroy();
    });

    it('stops old weather frame writes and rescheduling without cancelling or destroying inline', () => {
        const cancel = vi.fn(), frames: FrameRequestCallback[] = [];
        vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.push(callback); return frames.length; });
        vi.stubGlobal('cancelAnimationFrame', cancel);
        const display = createDisplayManagerMock(), handler = new WeatherHandler(display, createStateManagerMock(), createEventBusMock());
        handler.execute({ density: 1, fadeIn: 1000, type: 'weather' });
        const effect = display.layers.foregroundEffects.children[0], particle = effect.children[0];
        const destroy = vi.spyOn(effect, 'destroy'), position = { x: particle.x, y: particle.y };
        retirePresentationRestoreOwners(capturePresentationRestoreOwners([handler]));
        expect(cancel).not.toHaveBeenCalled(); expect(destroy).not.toHaveBeenCalled();
        const frame = frames.shift()!; frame(1000);
        expect({ x: particle.x, y: particle.y }).toEqual(position); expect(effect.alpha).toBe(0); expect(frames).toHaveLength(0);
        handler.destroy();
    });

    it('cannot use a replaced weather frame to advance a newer effect with the same ID', () => {
        const frames: FrameRequestCallback[] = [];
        vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.push(callback); return frames.length; });
        vi.stubGlobal('cancelAnimationFrame', vi.fn());
        const display = createDisplayManagerMock(), handler = new WeatherHandler(display, createStateManagerMock(), createEventBusMock());
        handler.execute({ density: 1, fadeIn: 1000, id: 'rain', type: 'weather' }); const oldFrame = frames.shift()!;
        handler.execute({ density: 1, fadeIn: 1000, id: 'rain', type: 'weather' }); const effect = display.layers.foregroundEffects.children[0];
        oldFrame(1000); expect(effect.alpha).toBe(0); expect(frames).toHaveLength(1);
        frames.shift()!(1000); expect(effect.alpha).toBeGreaterThan(0); handler.destroy();
    });

    it('gates old flash tween transfers and completion while a new flash remains usable', async () => {
        const animation = animationFixture(), display = createDisplayManagerMock(); const handler = new FlashHandler(animation.animations, display);
        const old = handler.execute({ type: 'flash', wait: true }); const rect = display.layers.overlay.children[0], destroy = vi.spyOn(rect, 'destroy');
        retirePresentationRestoreOwners(capturePresentationRestoreOwners([handler]));
        expect(animation.killTweensOf).not.toHaveBeenCalled(); expect(destroy).not.toHaveBeenCalled();
        animation.pending[0].target.alpha = 0.1; animation.pending[0].variables.onUpdate?.(); animation.pending[0].finish(); await old;
        expect(rect.alpha).toBe(1); expect(destroy).not.toHaveBeenCalled();
        const next = handler.execute({ type: 'flash', wait: true }); const nextRect = display.layers.overlay.children[1];
        animation.pending[1].target.alpha = 0.4; animation.pending[1].variables.onUpdate?.(); expect(nextRect.alpha).toBe(0.4);
        animation.pending[1].finish(); await next; expect(nextRect.destroyed).toBe(true); handler.destroy();
    });

    it('tweens detached shake offsets so old updates cannot write shared layers after retirement', async () => {
        const animation = animationFixture(), display = createDisplayManagerMock(); const handler = new ShakeHandler(animation.animations, display);
        const old = handler.execute({ type: 'shake', wait: true });
        expect(animation.pending[0].target).toEqual({ x: 0, y: 0 });
        animation.pending[0].target.x = 3; animation.pending[0].variables.onUpdate?.(); expect(animation.set).toHaveBeenCalledOnce();
        retirePresentationRestoreOwners(capturePresentationRestoreOwners([handler]));
        animation.set.mockClear(); expect(animation.killTweensOf).not.toHaveBeenCalled();
        animation.pending[0].target.x = 9; animation.pending[0].variables.onUpdate?.(); animation.pending[0].finish(); await old;
        expect(animation.set).not.toHaveBeenCalled();
        const next = handler.execute({ type: 'shake', wait: true }); animation.pending[1].target.x = 4; animation.pending[1].variables.onUpdate?.();
        expect(animation.set).toHaveBeenCalledOnce(); animation.pending[1].finish(); await next; handler.destroy();
    });

    it('invalidates a prepared owner when another finite effect begins or execute is replaced', async () => {
        const animation = animationFixture(), handler = new FlashHandler(animation.animations, createDisplayManagerMock());
        const initial = capturePresentationRestoreOwners([handler]); await handler.execute({ type: 'flash' });
        expect(isPresentationRestoreCurrent(initial)).toBe(false);
        const pending = capturePresentationRestoreOwners([handler]); handler.execute = async () => {};
        expect(isPresentationRestoreCurrent(pending)).toBe(false); handler.destroy();
    });

    it('restores weather through captured native helpers and suppresses only the exact save notification', async () => {
        const frames: FrameRequestCallback[] = [];
        vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.push(callback); return frames.length; });
        vi.stubGlobal('cancelAnimationFrame', vi.fn());
        const display = createDisplayManagerMock(), events = createEventBusMock(), handler = new WeatherHandler(display, createStateManagerMock(), events);
        const system = { ...createDefaultSystemState(), weather: { rain: { density: 1, id: 'rain', preset: 'rain' as const } } };
        const restoration = capturePresentationRestorers([handler]);
        await restoration.restore(system, () => true);
        expect(frames).toHaveLength(1);
        const effect = display.layers.foregroundEffects.children[0];
        const save = { system };
        restoration.notify(save, () => events.emit('state:loaded', save as never));
        expect(display.layers.foregroundEffects.children[0]).toBe(effect); expect(frames).toHaveLength(1);
        events.emit('state:loaded', { system } as never);
        expect(display.layers.foregroundEffects.children[0]).not.toBe(effect); handler.destroy();
    });

    it('refuses replaced weather dependencies before redraw and cancels persistence after a reentrant mount', async () => {
        vi.stubGlobal('requestAnimationFrame', vi.fn());
        const display = createDisplayManagerMock(), state = createStateManagerMock(), handler = new WeatherHandler(display, state, createEventBusMock());
        const system = { ...createDefaultSystemState(), weather: { rain: { density: 1, id: 'rain', preset: 'rain' as const } } };
        let owns = true;
        display.layers.foregroundEffects.on('childAdded', () => { owns = false; });
        const restoration = capturePresentationRestorers([handler]);
        await expect(restoration.restore(system, () => owns)).rejects.toThrow(/cancelled/);
        expect(state.system.weather).toEqual({}); expect(display.layers.foregroundEffects.children).toHaveLength(0);
        expect(requestAnimationFrame).not.toHaveBeenCalled();
        Reflect.set(handler, 'display', createDisplayManagerMock());
        await expect(restoration.restore(system, () => true)).rejects.toThrow(/cancelled/); handler.destroy();
    });

    it('refuses changed weather method bindings instead of dispatching overridden restore code', async () => {
        const handler = new WeatherHandler(createDisplayManagerMock(), createStateManagerMock(), createEventBusMock());
        const restoration = capturePresentationRestorers([handler]);
        const replacement = vi.spyOn(handler, 'restoreSystem');
        await expect(restoration.restore(createDefaultSystemState(), () => true)).rejects.toThrow(/cancelled/);
        expect(replacement).not.toHaveBeenCalled(); handler.destroy();
    });

    it('blocks real GSAP shake writes after retirement even when handler cleanup is skipped', async () => {
        const animations = new AnimationManager(), display = createDisplayManagerMock(), handler = new ShakeHandler(animations, display);
        const pending = handler.execute({ duration: 1000, type: 'shake', wait: true });
        const tween = gsap.globalTimeline.getChildren(false, true, false).at(-1) as gsap.core.Tween;
        tween.totalProgress(0.3);
        const before = [display.layers.background, display.layers.backgroundEffects, display.layers.sprites, display.layers.foregroundEffects].map(layer => ({ x: layer.x, y: layer.y }));
        retirePresentationRestoreOwners(capturePresentationRestoreOwners([handler]));
        tween.totalProgress(1); await pending;
        const after = [display.layers.background, display.layers.backgroundEffects, display.layers.sprites, display.layers.foregroundEffects].map(layer => ({ x: layer.x, y: layer.y }));
        expect(after).toEqual(before); handler.destroy(); animations.clear();
    });

    it('blocks real GSAP flash alpha writes and destruction after retirement without cleanup', async () => {
        const animations = new AnimationManager(), display = createDisplayManagerMock(), handler = new FlashHandler(animations, display);
        const pending = handler.execute({ duration: 1000, type: 'flash', wait: true });
        const tween = gsap.globalTimeline.getChildren(false, true, false).at(-1) as gsap.core.Tween;
        tween.totalProgress(0.3);
        const rect = display.layers.overlay.children[0], alpha = rect.alpha;
        expect(alpha).toBeLessThan(1);
        retirePresentationRestoreOwners(capturePresentationRestoreOwners([handler]));
        tween.totalProgress(1); await pending;
        expect(rect.alpha).toBe(alpha); expect(rect.destroyed).toBe(false); handler.destroy(); animations.clear();
    });

    it('kills only the retired cue flash and settles its wait while a separate flash remains active', async () => {
        const { flow } = createFlowManagerHarness([]), cue = new AbortController();
        const animations = new AnimationManager(), display = createDisplayManagerMock();
        flow.registerHandler(new FlashHandler(animations, display));
        try {
            await flow.runCommand({ duration: 10_000, type: 'flash' });
            const active = runGeneratedCommand(flow, { duration: 10_000, type: 'flash', wait: true }, undefined, 'dialogue-cue', cue.signal);
            const [ordinary, current] = display.layers.overlay.children;
            cue.abort(); await active;
            expect(current.destroyed).toBe(true);
            expect(display.layers.overlay.children).toEqual([ordinary]);
            expect(animations.hasPendingFiniteEffects()).toBe(true);
        } finally { flow.destroy(); animations.clear(); }
    });

    it('restores the other active shake position and ignores further writes from a cancelled cue', async () => {
        const { flow } = createFlowManagerHarness([]), cue = new AbortController();
        const animation = animationFixture(), display = createDisplayManagerMock();
        flow.registerHandler(new ShakeHandler(animation.animations, display));
        try {
            await flow.runCommand({ type: 'shake' });
            const active = runGeneratedCommand(flow, { type: 'shake', wait: true }, undefined, 'dialogue-cue', cue.signal);
            const [ordinary, current] = animation.pending;
            ordinary.target.x = 4; ordinary.variables.onUpdate?.();
            current.target.x = 9; current.variables.onUpdate?.();
            animation.set.mockClear();
            cue.abort(); await active;
            expect(animation.killTweensOf).toHaveBeenCalledExactlyOnceWith(current.target);
            current.variables.onUpdate?.(); current.finish();
            expect(animation.set).toHaveBeenCalledExactlyOnceWith(expect.any(Array), { x: 4, y: 0 });
            ordinary.target.x = 6; ordinary.variables.onUpdate?.();
            expect(animation.set.mock.lastCall?.[1]).toEqual({ x: 6, y: 0 });
            ordinary.finish();
        } finally { flow.destroy(); }
    });
});
