import type { EngineDeps } from '@zeffuro/zerith-core';

import { Engine, EventBus, FlowManager, HistoryManager, SceneManager, StateManager } from '@zeffuro/zerith-core';
import { expect, it, vi } from 'vitest';

import { buildDebugSourceTargets } from '../debugSourceTargets';
import { createNativeDebugRunSession } from '../nativeDebugRunSession';

vi.mock('@pixi/sound', () => ({ sound: {} }));

async function fixture() {
    const events = new EventBus(), logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn() };
    const script = [{ lineId: 'line', speaker: '', text: 'Exact line', type: 'dialogue' }];
    const scenes = new SceneManager({ assets: { preloadSceneAssets: async () => {} }, events, logger });
    scenes.loadOwnedContent({ A: script }); await scenes.jumpToScene('A');
    const flow = new FlowManager({ events, handlers: new Map(), logger: logger as never, scenes });
    const execute = vi.fn(); flow.registerHandler({ autoNext: false, execute, type: 'dialogue' });
    const engine = new Engine({}, { animations: { clear() {} }, assets: {}, audio: { stopAll() {} }, display: { clearLayers() {} }, events, flow,
        history: new HistoryManager(), input: { detach() {} }, items: { clear() {} }, notifications: {}, overlay: {}, saves: {}, scenes, spritesheets: {}, startScreen: {}, state: new StateManager(events) } as unknown as EngineDeps);
    engine.logger = logger as never;
    const index = buildDebugSourceTargets([{ commands: script, kind: 'scene', name: 'A' }]);
    if (index.status !== 'ready') throw new Error('Fixture source targets unavailable.');
    return { bindings: index.targets.map(target => Object.freeze({ current: () => true, target })), engine, events, execute, flow, logger, scenes };
}
async function settle() { for (let index = 0; index < 80; index++) await Promise.resolve(); }

it('holds a real native entry before its handler and continues the same context once', async () => {
    const h = await fixture(), session = createNativeDebugRunSession(h.engine, () => true);
    try {
        expect(session.arm(h.bindings)).toBe(true); h.flow.start(); await settle();
        const selected = session.getSnapshot().execution;
        expect(session.getSnapshot().phase).toBe('held'); expect(h.execute).not.toHaveBeenCalled();
        expect(session.continue()).toBe(true); await settle(); expect(h.execute).toHaveBeenCalledOnce();
        expect(h.execute.mock.calls[0][1]).toBe(selected); expect(h.logger.error).not.toHaveBeenCalled();
    } finally { session.dispose(); h.engine.destroy(); }
});

it('native Engine.destroy disposes its session before later resource callbacks and prevents its held handler', async () => {
    const h = await fixture(), session = createNativeDebugRunSession(h.engine, () => true);
    try {
        session.arm(h.bindings); h.flow.start(); await settle(); expect(session.getSnapshot().phase).toBe('held');
        h.engine.destroy(); await settle(); expect(session.getSnapshot().phase).toBe('disposed');
        expect(h.execute).not.toHaveBeenCalled(); expect(session.arm(h.bindings)).toBe(false); expect(h.logger.error).not.toHaveBeenCalled();
    } finally { session.dispose(); h.engine.destroy(); }
});

it.each(['flow', 'events'] as const)('retires a replaced engine %s while leaving a newer engine playback untouched', async key => {
    const h = await fixture(), next = await fixture();
    const session = createNativeDebugRunSession(h.engine, () => true);
    const newer = createNativeDebugRunSession(next.engine, () => true);
    const before = Object.getOwnPropertyDescriptor(h.engine, key)!;
    try {
        session.arm(h.bindings); newer.arm(next.bindings); h.flow.start(); next.flow.start(); await settle();
        Object.defineProperty(h.engine, key, { ...before, value: next.engine[key] }); session.refresh(); await settle();
        expect(session.getSnapshot().phase).toBe('retired'); expect(h.flow.isStarted).toBe(false); expect(h.execute).not.toHaveBeenCalled();
        expect(newer.getSnapshot().phase).toBe('held'); expect(next.flow.isStarted).toBe(true);
        Object.defineProperty(h.engine, key, before); expect(session.arm(h.bindings)).toBe(false);
        newer.continue(); await settle(); expect(next.execute).toHaveBeenCalledOnce();
    } finally { Object.defineProperty(h.engine, key, before); session.dispose(); newer.dispose(); h.engine.destroy(); next.engine.destroy(); }
});

it('rechecks engine identity after the permanent owner callback without stopping a newer flow', async () => {
    const h = await fixture(), next = await fixture(); let replace = false;
    const before = Object.getOwnPropertyDescriptor(h.engine, 'flow')!;
    const session = createNativeDebugRunSession(h.engine, () => { if (replace) Object.defineProperty(h.engine, 'flow', { ...before, value: next.flow }); return true; });
    const newer = createNativeDebugRunSession(next.engine, () => true);
    try {
        session.arm(h.bindings); newer.arm(next.bindings); h.flow.start(); next.flow.start(); await settle();
        replace = true; expect(session.continue()).toBe(false); await settle();
        expect(h.flow.isStarted).toBe(false); expect(newer.getSnapshot().phase).toBe('held'); expect(next.flow.isStarted).toBe(true);
    } finally { Object.defineProperty(h.engine, 'flow', before); session.dispose(); newer.dispose(); h.engine.destroy(); next.engine.destroy(); }
});

it('uses native stop and the native quiet getter instead of replaced instance properties', async () => {
    const h = await fixture(); const getter = vi.fn(() => true), stop = vi.fn();
    Object.defineProperty(h.flow, 'stop', { configurable: true, value: stop });
    Object.defineProperty(h.flow, 'isRestoringPresentation', { configurable: true, get: getter });
    const session = createNativeDebugRunSession(h.engine, () => true);
    try {
        session.arm(h.bindings); h.flow.start(); await settle(); expect(session.getSnapshot().phase).toBe('held');
        session.cancel(); await settle(); expect(h.flow.isStarted).toBe(false); expect(stop).not.toHaveBeenCalled(); expect(getter).not.toHaveBeenCalled();
        expect(h.execute).not.toHaveBeenCalled();
    } finally { Reflect.deleteProperty(h.flow, 'stop'); Reflect.deleteProperty(h.flow, 'isRestoringPresentation'); session.dispose(); h.engine.destroy(); }
});

it('ignores actual quiet presentation replay without capturing another stop', async () => {
    const h = await fixture(), session = createNativeDebugRunSession(h.engine, () => true);
    try {
        session.arm(h.bindings); h.flow.start(); await settle(); session.continue(); await settle();
        const saved = h.flow.captureSaveContinuation(); h.flow.stop(); h.flow.restoreSaveContinuation(saved); h.flow.start(); await settle();
        expect(h.execute).toHaveBeenCalledTimes(2); expect(session.getSnapshot().phase).toBe('continuing'); expect(session.continue()).toBe(false);
        expect(h.logger.error).not.toHaveBeenCalled();
    } finally { session.dispose(); h.engine.destroy(); }
});

it('Continue preserves native manual pause and another generic suspension', async () => {
    const h = await fixture(), session = createNativeDebugRunSession(h.engine, () => true); let release: (() => void) | undefined;
    try {
        session.arm(h.bindings); h.flow.start(); await settle(); h.flow.pause(); release = h.flow.acquireSuspension();
        session.continue(); await settle(); expect(h.execute).not.toHaveBeenCalled(); h.flow.resume(); await settle(); expect(h.execute).not.toHaveBeenCalled();
        release(); release = undefined; await settle(); expect(h.execute).toHaveBeenCalledOnce();
    } finally { release?.(); session.dispose(); h.engine.destroy(); }
});

it.each(['false', 'throw'] as const)('refuses an expired external owner (%s) and never revives after ABA', async mode => {
    const h = await fixture(); let valid = false;
    const session = createNativeDebugRunSession(h.engine, () => { if (mode === 'throw' && !valid) throw new Error('retired'); return valid; });
    try {
        expect(session.arm(h.bindings)).toBe(false); valid = true; expect(session.arm(h.bindings)).toBe(false);
        expect(session.getSnapshot().phase).toBe('retired'); expect(h.execute).not.toHaveBeenCalled();
    } finally { session.dispose(); h.engine.destroy(); }
});

it('cleans only its captured listener even if event methods are replaced later', async () => {
    const h = await fixture(); const foreign = vi.fn(); h.events.on('flow:execution', foreign);
    const session = createNativeDebugRunSession(h.engine, () => true);
    const before = Object.getOwnPropertyDescriptor(h.events, 'off'); const off = vi.fn();
    try {
        session.arm(h.bindings); h.flow.start(); await settle(); const context = session.getSnapshot().execution!;
        Object.defineProperty(h.events, 'off', { configurable: true, value: off }); session.dispose(); session.dispose();
        h.events.emit('flow:execution', context); expect(foreign).toHaveBeenCalledTimes(2); expect(off).not.toHaveBeenCalled();
        expect(session.getSnapshot().phase).toBe('disposed'); expect(h.execute).not.toHaveBeenCalled();
    } finally { if (before) Object.defineProperty(h.events, 'off', before); else Reflect.deleteProperty(h.events, 'off'); session.dispose(); h.engine.destroy(); }
});

it('contains a subscription failure after registration and removes its callback', async () => {
    const h = await fixture(); const on = h.events.on.bind(h.events); const off = vi.spyOn(h.events, 'off');
    h.events.on = (event, listener) => { on(event, listener); throw new Error('subscription failed'); };
    const session = createNativeDebugRunSession(h.engine, () => true);
    try { expect(session.arm(h.bindings)).toBe(false); expect(off).toHaveBeenCalledOnce(); expect(session.getSnapshot().phase).toBe('retired'); }
    finally { session.dispose(); h.engine.destroy(); }
});

it('handles destruction reentrantly during subscription and immediate registry disposal', async () => {
    const h = await fixture(); const on = h.events.on.bind(h.events);
    h.events.on = (event, listener) => { on(event, listener); h.engine.destroy(); };
    const session = createNativeDebugRunSession(h.engine, () => true);
    try { expect(session.getSnapshot().phase).toBe('disposed'); expect(session.arm(h.bindings)).toBe(false); await settle(); expect(h.execute).not.toHaveBeenCalled(); }
    finally { session.dispose(); h.engine.destroy(); }
});

it('does not stop newer native playback created by unsubscribe during disposal', async () => {
    const h = await fixture(); const off = h.events.off.bind(h.events); let restart = false;
    h.events.off = (event, listener) => {
        off(event, listener);
        if (restart) { restart = false; h.flow.stop(); h.scenes.currentIndex = 0; h.flow.start(); }
    };
    const session = createNativeDebugRunSession(h.engine, () => true);
    try {
        session.arm(h.bindings); h.flow.start(); await settle(); restart = true; session.dispose(); await settle();
        expect(session.getSnapshot().phase).toBe('disposed'); expect(h.flow.isStarted).toBe(true); expect(h.execute).toHaveBeenCalledOnce();
    } finally { session.dispose(); h.engine.destroy(); }
});

it('removes only its native bus callback even if the captured off override throws first', async () => {
    const h = await fixture(); const foreign = vi.fn(); h.events.on('flow:execution', foreign);
    h.events.off = () => { throw new Error('off failed'); };
    const session = createNativeDebugRunSession(h.engine, () => true);
    try {
        session.arm(h.bindings); h.flow.start(); await settle(); session.dispose();
        const table = Object.getOwnPropertyDescriptor(h.events, 'listeners')!.value as Map<string, Set<unknown>>;
        expect(table.get('flow:execution')?.size).toBe(1); expect(h.execute).not.toHaveBeenCalled();
    } finally { session.dispose(); h.engine.destroy(); }
});

it('returns a disposed session when registered after native engine destruction', async () => {
    const h = await fixture(); h.engine.destroy(); await settle();
    const session = createNativeDebugRunSession(h.engine, () => true);
    expect(session.getSnapshot().phase).toBe('disposed'); expect(session.arm(h.bindings)).toBe(false); session.dispose();
});

it('rejects an engine flow accessor without invoking it', async () => {
    const h = await fixture(); const before = Object.getOwnPropertyDescriptor(h.engine, 'flow')!, get = vi.fn(() => h.flow);
    Object.defineProperty(h.engine, 'flow', { configurable: true, get });
    const session = createNativeDebugRunSession(h.engine, () => true);
    try { expect(session.arm(h.bindings)).toBe(false); expect(get).not.toHaveBeenCalled(); }
    finally { Object.defineProperty(h.engine, 'flow', before); session.dispose(); h.engine.destroy(); }
});

it('refuses foreign flows without invoking their public stop or restore getter', async () => {
    const h = await fixture(); const before = Object.getOwnPropertyDescriptor(h.engine, 'flow')!, getter = vi.fn(() => false), stop = vi.fn();
    const foreign = Object.defineProperty({ stop }, 'isRestoringPresentation', { get: getter });
    Object.defineProperty(h.engine, 'flow', { ...before, value: foreign });
    const session = createNativeDebugRunSession(h.engine, () => true);
    try {
        expect(session.arm(h.bindings)).toBe(false); h.flow.start(); await settle();
        expect(getter).not.toHaveBeenCalled(); expect(stop).not.toHaveBeenCalled(); expect(session.getSnapshot().phase).toBe('retired');
    } finally { Object.defineProperty(h.engine, 'flow', before); session.dispose(); h.engine.destroy(); }
});

it('does not invoke a replaced reset through native stop or continue the old held handler', async () => {
    const h = await fixture(), session = createNativeDebugRunSession(h.engine, () => true); const reset = vi.fn();
    try {
        session.arm(h.bindings); h.flow.start(); await settle(); expect(session.getSnapshot().phase).toBe('held');
        Object.defineProperty(h.flow, 'reset', { configurable: true, value: reset }); session.cancel(); await settle();
        expect({ handler: h.execute.mock.calls.length, reset: reset.mock.calls.length }).toEqual({ handler: 0, reset: 0 });
    } finally { Reflect.deleteProperty(h.flow, 'reset'); session.dispose(); h.engine.destroy(); }
});
