import { describe, expect, it, vi } from 'vitest';

import type { Engine } from '../../Engine';

import { EventBus } from '../../managers/EventBus';
import { bindDefaultInputEvents } from '../bindDefaultInputEvents';

describe('default save input errors', () => {
    it('shows an unsafe capture error instead of throwing from the keyboard event', () => {
        const events = new EventBus();
        const show = vi.fn();
        bindDefaultInputEvents({ events, flow: {}, notifications: { show }, saves: { save: () => { throw new Error('Wait for command'); } } } as unknown as Engine);
        expect(() => events.emit('input:save', 1)).not.toThrow();
        expect(show).toHaveBeenCalledExactlyOnceWith('Wait for command');
    });

    it('shows rejected loads and keeps the event listener usable for a later successful load', async () => {
        const events = new EventBus();
        const show = vi.fn();
        const applySaveState = vi.fn().mockRejectedValueOnce(new Error('Content changed')).mockImplementationOnce(() => Promise.resolve());
        bindDefaultInputEvents({ applySaveState, events, flow: {}, notifications: { show }, saves: { load: vi.fn(() => Promise.resolve({})) } } as unknown as Engine);
        events.emit('input:load', 1);
        await vi.waitFor(() => expect(show).toHaveBeenCalledWith('Content changed'));
        events.emit('input:load', 1);
        await vi.waitFor(() => expect(show).toHaveBeenLastCalledWith('Game Loaded!'));
    });
});


it('fences duplicate rollback inputs and reports an adopted presentation failure before retry', async () => {
    const events = new EventBus(); const show = vi.fn();
    let reject!: (error: Error) => void;
    const handle = {};
    const restoreCheckpoint = vi.fn().mockImplementationOnce(() => new Promise<void>((_resolve, fail) => { reject = fail; })).mockImplementation(() => Promise.resolve());
    bindDefaultInputEvents({ checkpoints: { backTarget: () => handle }, events, flow: {}, isStarted: true, notifications: { show }, overlay: { isOpen: false }, restoreCheckpoint, saves: {} } as unknown as Engine);
    events.emit('input:rollback'); events.emit('input:rollback');
    expect(restoreCheckpoint).toHaveBeenCalledExactlyOnceWith(handle);
    reject(new Error('Presentation could not be restored.'));
    await vi.waitFor(() => expect(show).toHaveBeenCalledWith('Presentation could not be restored.'));
    events.emit('input:rollback');
    expect(restoreCheckpoint).toHaveBeenCalledTimes(2);
});

it('ignores rollback behind menus, before start and without an earlier moment', () => {
    const events = new EventBus(); const restoreCheckpoint = vi.fn();
    const engine = { checkpoints: { backTarget: () => {} }, events, flow: {}, isStarted: false, notifications: { show: vi.fn() }, overlay: { isOpen: false }, restoreCheckpoint, saves: {} };
    bindDefaultInputEvents(engine as unknown as Engine);
    events.emit('input:rollback'); engine.isStarted = true; engine.overlay.isOpen = true;
    events.emit('input:rollback'); engine.overlay.isOpen = false; events.emit('input:rollback');
    expect(restoreCheckpoint).not.toHaveBeenCalled();
});
