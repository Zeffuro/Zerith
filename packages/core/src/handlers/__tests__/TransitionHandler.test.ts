import { describe, expect, it, vi } from 'vitest';

import type { IAnimationManager, IStateManager } from '../../interfaces/managers';
import type { SaveState } from '../../managers/SaveManager';

import { EventBus } from '../../managers/EventBus';
import { createDisplayManagerMock } from '../../test-utils/audioHarness';
import { createDefaultSystemState } from '../../types';
import { TransitionHandler } from '../TransitionHandler';

function context() {
    const to = vi.fn(() => Promise.resolve());
    const killTweensOf = vi.fn();
    const display = createDisplayManagerMock();
    const handler = new TransitionHandler({ killTweensOf, to } as unknown as IAnimationManager, display);
    return { display, handler, killTweensOf, to };
}

describe('TransitionHandler', () => {
    it('restores settled opacity and clears the overlay for older saves without fade state', async () => {
        const events = new EventBus();
        const state = { system: createDefaultSystemState() };
        const display = createDisplayManagerMock();
        const to = vi.fn(() => Promise.resolve());
        const handler = new TransitionHandler({ killTweensOf: vi.fn(), to } as unknown as IAnimationManager, display, state as IStateManager, events);
        await handler.execute({ action: 'fade_out', duration: 0, type: 'transition' });
        expect(state.system.fadeAlpha).toBe(1);
        const save: SaveState = { index: 0, meta: { savedAt: 0, sceneName: 'intro', slot: 1 }, sceneName: 'intro', state: {}, system: { ...createDefaultSystemState(), fadeAlpha: 0.4 } };
        events.emit('state:loaded', save);
        expect(display.layers.overlay.children).toHaveLength(1);
        expect(display.layers.overlay.children[0].alpha).toBe(0.4);
        expect(to).toHaveBeenCalledOnce();
        events.emit('state:loaded', { ...save, system: createDefaultSystemState() });
        expect(display.layers.overlay.children).toHaveLength(0);
        handler.destroy();
        events.emit('state:loaded', save);
        expect(display.layers.overlay.children).toHaveLength(0);
    });

    it('does not publish an old completed fade after reset and state replacement', async () => {
        let complete!: () => void;
        const state = { system: createDefaultSystemState() };
        const to = vi.fn(() => new Promise<void>(resolve => { complete = resolve; }));
        const handler = new TransitionHandler({ killTweensOf: vi.fn(), to } as unknown as IAnimationManager, createDisplayManagerMock(), state as IStateManager);
        const pending = handler.execute({ action: 'fade_out', type: 'transition' });
        handler.reset();
        state.system = { ...createDefaultSystemState(), fadeAlpha: 0.2 };
        complete(); await pending;
        expect(state.system.fadeAlpha).toBe(0.2);
        handler.destroy();
    });

    it.each([Number.NaN, Infinity, -0.1, 1.1])('refuses an invalid saved opacity %s', alpha => {
        const events = new EventBus();
        const display = createDisplayManagerMock();
        const handler = new TransitionHandler({ killTweensOf: vi.fn() } as unknown as IAnimationManager, display, undefined, events);
        events.emit('state:loaded', { index: 0, meta: { savedAt: 0, sceneName: 'intro', slot: 1 }, sceneName: 'intro', state: {}, system: { ...createDefaultSystemState(), fadeAlpha: alpha } });
        expect(display.layers.overlay.children).toHaveLength(0);
        handler.destroy();
    });

    it.each([
        { action: 'fade_out' as const, start: 0, target: 1 },
        { action: 'fade_in' as const, start: 1, target: 0 },
    ])('starts the first $action from its visible opposite', async ({ action, start, target }) => {
        const { display, handler, to } = context();
        const pending = handler.execute({ action, type: 'transition' });
        const [overlay] = display.layers.overlay.children;
        expect(overlay.alpha).toBe(start);
        expect(to).toHaveBeenCalledExactlyOnceWith({ alpha: start }, expect.objectContaining({ alpha: target, duration: 0.5, ease: 'power2.inOut' }));
        await pending;
        expect(overlay.alpha).toBe(target);
        handler.destroy();
    });

    it('honors an explicit instant duration and retains an existing fade position', async () => {
        const { display, handler, to } = context();
        await handler.execute({ action: 'fade_out', duration: 0, type: 'transition' });
        const [overlay] = display.layers.overlay.children;
        expect(to).toHaveBeenLastCalledWith({ alpha: 0 }, expect.objectContaining({ alpha: 1, duration: 0, ease: 'power2.inOut' }));
        overlay.alpha = 0.4;
        const pending = handler.execute({ action: 'fade_in', duration: 250, type: 'transition' });
        expect(display.layers.overlay.children).toEqual([overlay]);
        expect(overlay.alpha).toBe(0.4);
        expect(to).toHaveBeenLastCalledWith({ alpha: 0.4 }, expect.objectContaining({ alpha: 0, duration: 0.25, ease: 'power2.inOut' }));
        await pending;
        expect(overlay.alpha).toBe(0);
        handler.destroy();
    });

    it('cancels and releases the old overlay before a fresh transition', async () => {
        const { display, handler, killTweensOf } = context();
        await handler.execute({ action: 'fade_in', type: 'transition' });
        const [overlay] = display.layers.overlay.children;
        handler.reset();
        expect(killTweensOf).toHaveBeenCalledExactlyOnceWith(overlay);
        expect(overlay.destroyed).toBe(true);
        expect(display.layers.overlay.children).toHaveLength(0);
        await handler.execute({ action: 'fade_out', type: 'transition' });
        expect(display.layers.overlay.children[0]).not.toBe(overlay);
        expect(display.layers.overlay.children[0].alpha).toBe(1);
        handler.destroy();
    });
});
