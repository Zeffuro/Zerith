import { expect, it, vi } from 'vitest';

import type { CommandHandlerRegistry } from '../../interfaces/ICommandHandler';
import type { ExecutionEntryHold } from '../../runtime/executionEntryHold';

import { holdNativeExecutionEntry } from '../../runtime/executionEntryHold';
import { SchemaRegistry } from '../../schemas';
import { EventBus } from '../EventBus';
import { FlowManager } from '../FlowManager';
import { SceneManager } from '../SceneManager';

function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>(done => { resolve = done; });
    return { promise, resolve };
}
async function fixture(owned = true) {
    const events = new EventBus(), gates: ReturnType<typeof deferred>[] = [], logger = { error: vi.fn(), warn: vi.fn() };
    let delayed = false;
    const preload = vi.fn(() => { const gate = deferred(); if (delayed) gates.push(gate); else gate.resolve(); return gate.promise; });
    const scenes = new SceneManager({ assets: { preloadSceneAssets: preload }, events, logger });
    const scripts = { A: [{ duration: 0, type: 'wait' }], B: [{ duration: 1, type: 'wait' }], C: [{ duration: 2, type: 'wait' }] };
    if (owned) scenes.loadOwnedContent(scripts); else scenes.loadScenes(scripts);
    await scenes.jumpToScene('A'); delayed = true; preload.mockClear();
    return { events, gates, logger, preload, scenes, scripts };
}

it('a newer jump from cancellation callback is preserved without outer adoption', async () => {
    const h = await fixture(), first = h.scenes.jumpToScene('A'); let newer: Promise<void> | undefined;
    h.events.once('scene:loaded', () => { newer = h.scenes.jumpToScene('C'); });
    const old = h.scenes.jumpToScene('B');
    expect(h.gates).toHaveLength(2);
    for (const gate of h.gates) gate.resolve(); await Promise.all([first, old, newer]);
    expect(h.scenes.currentSceneName).toBe('C'); expect(h.scenes.script[0]).toMatchObject({ duration: 2 });
});

it('an owner lost during awaited assets cannot publish its scene', async () => {
    const h = await fixture(); let owner = true;
    const loaded = vi.fn(); h.events.on('scene:loaded', loaded);
    const pending = h.scenes.jumpToScene('B', 0, () => owner);
    owner = false; h.gates[0].resolve(); await pending;
    expect(h.scenes.currentSceneName).toBe('A'); expect(h.scenes.script[0]).toMatchObject({ duration: 0 });
    expect(loaded).toHaveBeenCalledExactlyOnceWith('B');
});

it('an early false owner preserves a genuine held entry and performs no navigation effects', async () => {
    const h = await fixture(), handlers: CommandHandlerRegistry = new Map();
    const flow = new FlowManager({ events: h.events, handlers, logger: h.logger as never, scenes: h.scenes });
    flow.registerHandler({ execute() {}, type: 'wait' }); let lease: ExecutionEntryHold | undefined;
    h.events.once('flow:execution', context => { lease = holdNativeExecutionEntry(flow, context); });
    flow.start(); const loading = vi.fn(), navigation = h.scenes.getOwnedNavigation(); h.events.on('scene:loading', loading);
    try {
        expect(lease?.current()).toBe(true); await h.scenes.jumpToScene('B', 0, () => false);
        expect(lease?.current()).toBe(true); expect(h.scenes.getOwnedNavigation()).toBe(navigation);
        expect(h.preload).not.toHaveBeenCalled(); expect(loading).not.toHaveBeenCalled();
        expect(h.scenes.currentSceneName).toBe('A');
    } finally { lease?.release(); flow.destroy(); }
});

it('owner predicate reentry before cancellation cannot cancel its newer navigation', async () => {
    const h = await fixture(); let newer: Promise<void> | undefined, once = true;
    await h.scenes.jumpToScene('B', 0, () => { if (once) { once = false; newer = h.scenes.jumpToScene('C'); } return true; });
    expect(h.gates).toHaveLength(1); h.gates[0].resolve(); await newer;
    expect(h.scenes.currentSceneName).toBe('C');
});

it('an early false owner preserves a previously pending navigation', async () => {
    const h = await fixture(), pending = h.scenes.jumpToScene('C');
    const navigation = h.scenes.getOwnedNavigation();
    await h.scenes.jumpToScene('B', 0, () => false);
    expect(h.gates).toHaveLength(1); expect(h.scenes.getOwnedNavigation()).toBe(navigation);
    h.gates[0].resolve(); await pending; expect(h.scenes.currentSceneName).toBe('C');
});

it('owner callback source replacement refuses all outer navigation effects', async () => {
    const h = await fixture(), loading = vi.fn(); let once = true;
    h.events.on('scene:loading', loading);
    await h.scenes.jumpToScene('B', 0, () => {
        if (once) { once = false; h.scenes.getOwnedContent()!.replace({ kind: 'scene', name: 'B' }, [{ duration: 8, type: 'wait' }]); }
        return true;
    });
    expect(h.preload).not.toHaveBeenCalled(); expect(loading).not.toHaveBeenCalled(); expect(h.scenes.currentSceneName).toBe('A');
});

it('loading callback reentry avoids stale preload and preserves newer loading cleanup', async () => {
    const h = await fixture(), loaded = vi.fn(); let newer: Promise<void> | undefined, once = true;
    h.events.on('scene:loaded', loaded);
    h.events.on('scene:loading', () => { if (once) { once = false; newer = h.scenes.jumpToScene('C'); } });
    await h.scenes.jumpToScene('B'); expect(h.gates).toHaveLength(1); expect(loaded.mock.calls).toEqual([['B']]);
    h.gates[0].resolve(); await newer;
    expect(h.scenes.currentSceneName).toBe('C'); expect(loaded.mock.calls).toEqual([['B'], ['C']]);
});

it('an owner lost in the loading callback avoids asset work and cleans its exact loading state', async () => {
    const h = await fixture(), loaded = vi.fn(); let owner = true;
    h.events.on('scene:loaded', loaded); h.events.once('scene:loading', () => { owner = false; });
    await h.scenes.jumpToScene('B', 0, () => owner);
    expect(h.preload).not.toHaveBeenCalled(); expect(h.scenes.currentSceneName).toBe('A');
    expect(loaded).toHaveBeenCalledExactlyOnceWith('B');
});

it('older asset completion neither publishes nor clears a newer pending loading scene', async () => {
    const h = await fixture(), loaded = vi.fn(); h.events.on('scene:loaded', loaded);
    const old = h.scenes.jumpToScene('B');
    const newer = h.scenes.jumpToScene('C');
    expect(loaded.mock.calls).toEqual([['B']]); h.gates[0].resolve(); await old;
    expect(loaded.mock.calls).toEqual([['B']]); expect(h.scenes.currentSceneName).toBe('A');
    h.gates[1].resolve(); await newer;
    expect(h.scenes.currentSceneName).toBe('C'); expect(loaded.mock.calls).toEqual([['B'], ['C']]);
});

it.each(['scene', 'macro', 'catalog', 'reload', 'schema', 'closed'] as const)('%s source change during preload refuses stale runtime publication', async operation => {
    const h = await fixture(), pending = h.scenes.jumpToScene('B'), schema = SchemaRegistry.get('wait')!;
    try {
        if (operation === 'scene') h.scenes.addScene('B', [{ duration: 8, type: 'wait' }]);
        if (operation === 'macro') h.scenes.registerTemplate('M', [{ duration: 8, type: 'wait' }]);
        if (operation === 'catalog') h.scenes.getOwnedContent()!.replace({ kind: 'scene', name: 'C' }, [{ duration: 8, type: 'wait' }]);
        if (operation === 'reload') h.scenes.loadOwnedContent(h.scripts);
        if (operation === 'schema') SchemaRegistry.register('wait', schema);
        if (operation === 'closed') h.scenes.getOwnedContent()!.close();
        h.gates[0].resolve(); await pending; expect(h.scenes.currentSceneName).toBe('A');
        expect(h.scenes.script[0]).toMatchObject({ duration: 0 });
    } finally { if (operation === 'schema') SchemaRegistry.register('wait', schema); }
});

it('legacy in-place scene mutation during preload refuses stale runtime publication', async () => {
    const h = await fixture(false), pending = h.scenes.jumpToScene('B');
    h.scripts.B[0].duration = 8; h.gates[0].resolve(); await pending;
    expect(h.scenes.currentSceneName).toBe('A'); expect(h.scenes.script[0]).toMatchObject({ duration: 0 });
});

it.each([true, false])('normal navigation preserves cursor and authored data (owned=%s)', async owned => {
    const h = await fixture(owned), loaded = vi.fn(); h.events.on('scene:loaded', loaded);
    const pending = h.scenes.jumpToScene('B', 1); h.gates[0].resolve(); await pending;
    expect(h.scenes.currentSceneName).toBe('B'); expect(h.scenes.currentIndex).toBe(1);
    expect(h.scenes.script[0]).toMatchObject({ duration: 1 }); expect(loaded).toHaveBeenCalledExactlyOnceWith('B');
});

it('legacy navigation preserves custom non-JSON handler payloads', async () => {
    const h = await fixture(false), payload = new Map([['key', 1]]);
    h.scenes.addScene('B', [{ payload, type: 'custom' }]);
    const pending = h.scenes.jumpToScene('B'); h.gates[0].resolve(); await pending;
    expect(h.scenes.currentSceneName).toBe('B'); expect(h.scenes.script[0].payload).toBe(payload);
});

it('current preload rejection preserves runtime and clears only its loading state', async () => {
    const h = await fixture(), loaded = vi.fn(); h.events.on('scene:loaded', loaded);
    h.preload.mockRejectedValueOnce(new Error('asset failure'));
    await expect(h.scenes.jumpToScene('B')).rejects.toThrow('asset failure');
    expect(h.scenes.currentSceneName).toBe('A'); expect(loaded).toHaveBeenCalledExactlyOnceWith('B');
});
