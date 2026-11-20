import { expect, it, vi } from 'vitest';

import type { ExecutionEntryHold } from '../../runtime/executionEntryHold';

import { holdNativeExecutionEntry } from '../../runtime/executionEntryHold';
import { EventBus } from '../EventBus';
import { FlowManager } from '../FlowManager';
import { SceneManager } from '../SceneManager';

async function fixture() {
    const events = new EventBus(), logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn() };
    const scenes = new SceneManager({ assets: { preloadSceneAssets: async () => {} }, events, logger });
    scenes.loadOwnedContent({ A: [{ duration: 0, type: 'wait' }] }); await scenes.jumpToScene('A');
    const flow = new FlowManager({ events, handlers: new Map(), logger: logger as never, scenes });
    const execute = vi.fn(); flow.registerHandler({ autoNext: true, execute, type: 'wait' });
    let hold: ExecutionEntryHold | undefined;
    events.on('flow:execution', context => { hold = holdNativeExecutionEntry(flow, context); });
    return { execute, flow, hold: () => hold, logger };
}
async function settle() { for (let index = 0; index < 80; index++) await Promise.resolve(); }

it.each(['own-function', 'own-getter', 'prototype-function', 'prototype-getter'] as const)('retires an observed %s reset replacement without invoking it or reviving after repair', async kind => {
    const h = await fixture(); const target = kind.startsWith('own') ? h.flow : FlowManager.prototype;
    const before = Object.getOwnPropertyDescriptor(target, 'reset'); const replacement = vi.fn();
    try {
        h.flow.start(); await settle(); const hold = h.hold()!; expect(hold.current()).toBe(true);
        Object.defineProperty(target, 'reset', kind.endsWith('getter') ? { configurable: true, get: replacement } : { configurable: true, value: replacement });
        expect(hold.current()).toBe(false); expect(replacement).not.toHaveBeenCalled();
        if (before) Object.defineProperty(target, 'reset', before); else Reflect.deleteProperty(target, 'reset');
        expect(hold.current()).toBe(false); await settle(); expect(h.execute).not.toHaveBeenCalled(); expect(h.flow.isBusy).toBe(false);
    } finally { if (before) Object.defineProperty(target, 'reset', before); else Reflect.deleteProperty(target, 'reset'); h.flow.destroy(); }
});

it('refuses capabilities when the prototype reset was replaced before native flow construction', async () => {
    const before = Object.getOwnPropertyDescriptor(FlowManager.prototype, 'reset')!; const replacement = vi.fn();
    Object.defineProperty(FlowManager.prototype, 'reset', { ...before, value: replacement });
    const h = await fixture();
    try { h.flow.start(); await settle(); expect(h.hold()).toBeUndefined(); expect(h.execute).toHaveBeenCalledOnce(); expect(replacement).not.toHaveBeenCalled(); }
    finally { Object.defineProperty(FlowManager.prototype, 'reset', before); h.flow.destroy(); }
});

it('preserves legacy reset override behavior when native entry capability is unsupported', async () => {
    const h = await fixture(); const replacement = vi.fn(); Object.defineProperty(h.flow, 'reset', { configurable: true, value: replacement });
    try {
        h.flow.start(); await settle(); expect(h.hold()).toBeUndefined(); expect(h.execute).toHaveBeenCalledOnce();
        h.flow.stop(); expect(replacement).toHaveBeenCalledOnce(); expect(h.flow.isStarted).toBe(false);
    } finally { Reflect.deleteProperty(h.flow, 'reset'); h.flow.destroy(); }
});
