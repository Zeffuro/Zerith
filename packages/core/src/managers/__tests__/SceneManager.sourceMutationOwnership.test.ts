import { afterEach, expect, it, vi } from 'vitest';

import type { Script } from '../../types';

import { holdNativeExecutionEntry } from '../../runtime/executionEntryHold';
import { captureNativeExecutionRunIdentity, isNativeExecutionRunCurrent, startNativeExecutionRun } from '../../runtime/executionRun';
import { SchemaRegistry } from '../../schemas';
import { EventBus } from '../EventBus';
import { FlowManager } from '../FlowManager';
import { SceneManager } from '../SceneManager';

const releases: (() => void)[] = [];
async function fixture() {
    const events = new EventBus(), gates: (() => void)[] = [], logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn() };
    let delayed = false;
    const scenes = new SceneManager({ assets: { preloadSceneAssets: () => delayed ? new Promise<void>(resolve => { gates.push(resolve); }) : Promise.resolve() }, events, logger });
    scenes.loadOwnedContent({ A: [{ duration: 0, type: 'wait' }], B: [{ duration: 1, type: 'wait' }] }); await scenes.jumpToScene('A');
    const flow = new FlowManager({ events, handlers: new Map(), logger: logger as never, scenes });
    flow.registerHandler({ autoNext: true, execute() {}, type: 'wait' }); delayed = true;
    releases.push(() => { for (const release of gates) release(); flow.destroy(); });
    return { events, flow, gates, scenes };
}
afterEach(() => { for (const release of releases.splice(0)) release(); });

it('addScene does not adopt a catalog replaced by its own cancellation callback', async () => {
    const h = await fixture(), pending = h.scenes.jumpToScene('A');
    h.events.once('scene:loaded', () => h.scenes.loadOwnedContent({ A: [{ duration: 8, type: 'wait' }] }));
    h.scenes.addScene('A', [{ duration: 9, type: 'wait' }]); h.gates[0](); await pending;
    expect(h.scenes.readAuthoredUnit({ kind: 'scene', name: 'A' })).toEqual([{ duration: 8, type: 'wait' }]);
});

it('loadScenes does not close a newer owned catalog created by its cancellation callback', async () => {
    const h = await fixture(), pending = h.scenes.jumpToScene('A'); let catalog: ReturnType<typeof h.scenes.getOwnedContent>;
    h.events.once('scene:loaded', () => { h.scenes.loadOwnedContent({ A: [{ duration: 8, type: 'wait' }] }); catalog = h.scenes.getOwnedContent(); });
    h.scenes.loadScenes({ A: [{ duration: 9, type: 'wait' }] }); h.gates[0](); await pending;
    expect(h.scenes.getOwnedContent()).toBe(catalog); expect(h.scenes.readAuthoredUnit({ kind: 'scene', name: 'A' })).toEqual([{ duration: 8, type: 'wait' }]);
});

it('catalog replacement respects author ownership lost during schema validation', async () => {
    const h = await fixture(), catalog = h.scenes.getOwnedContent()!, schema = SchemaRegistry.get('wait')!;
    let owner = true;
    SchemaRegistry.register('wait', schema.refine(() => { owner = false; return true; }));
    try {
        catalog.replace({ kind: 'scene', name: 'A' }, [{ duration: 9, type: 'wait' }], () => owner);
        expect(catalog.read({ kind: 'scene', name: 'A' })).toEqual([{ duration: 0, type: 'wait' }]);
    } finally { SchemaRegistry.register('wait', schema); }
});

it('guarded addScene preserves a newer native run started synchronously by a schema callback', async () => {
    const h = await fixture(), release = h.flow.acquireSuspension(), schema = SchemaRegistry.get('wait')!;
    let newer: ReturnType<typeof startNativeExecutionRun>, once = true;
    SchemaRegistry.register('wait', schema.refine(() => { if (once) { once = false; newer = startNativeExecutionRun(h.flow); h.flow.pause(); } return true; }));
    try {
        const owner = captureNativeExecutionRunIdentity(h.flow)!;
        h.scenes.addScene('A', [{ duration: 9, type: 'wait' }], owner);
        expect(isNativeExecutionRunCurrent(newer!, h.flow)).toBe(true);
        expect(h.scenes.readAuthoredUnit({ kind: 'scene', name: 'A' })).toEqual([{ duration: 0, type: 'wait' }]);
    } finally { release(); SchemaRegistry.register('wait', schema); }
});

it.each(['add', 'load', 'catalog'] as const)('early false %s ownership preserves a genuine held entry and source', async operation => {
    const h = await fixture(), catalog = h.scenes.getOwnedContent()!, navigation = h.scenes.getOwnedNavigation();
    let hold: ReturnType<typeof holdNativeExecutionEntry>;
    h.events.once('flow:execution', execution => { hold = holdNativeExecutionEntry(h.flow, execution); });
    h.flow.start(); expect(hold?.current()).toBe(true);
    try {
        if (operation === 'add') h.scenes.addScene('A', [], () => false);
        if (operation === 'load') h.scenes.loadScenes({}, () => false);
        if (operation === 'catalog') expect(catalog.replace({ kind: 'scene', name: 'A' }, [], () => false)).toBe(false);
        expect(hold?.current()).toBe(true); expect(h.scenes.getOwnedContent()).toBe(catalog);
        expect(h.scenes.getOwnedNavigation()).toBe(navigation);
        expect(h.scenes.readAuthoredUnit({ kind: 'scene', name: 'A' })).toEqual([{ duration: 0, type: 'wait' }]);
    } finally { hold?.release(); }
});

it.each(['add', 'load'] as const)('%s refuses a stale request when its cancellation callback starts a newer jump', async operation => {
    const h = await fixture(), old = h.scenes.jumpToScene('A'); let next: Promise<void> | undefined;
    h.events.once('scene:loaded', () => { next = h.scenes.jumpToScene('B'); });
    if (operation === 'add') h.scenes.addScene('A', [{ duration: 9, type: 'wait' }]);
    else h.scenes.loadScenes({ A: [{ duration: 9, type: 'wait' }] });
    expect(h.gates).toHaveLength(2); h.gates[1](); await next; h.gates[0](); await old;
    expect(h.scenes.currentSceneName).toBe('B'); expect(h.scenes.readAuthoredUnit({ kind: 'scene', name: 'A' })).toEqual([{ duration: 0, type: 'wait' }]);
});

it.each(['add', 'load'] as const)('guarded %s refuses mutation when cancellation callback starts a newer native run', async operation => {
    const h = await fixture(), old = h.scenes.jumpToScene('A'), release = h.flow.acquireSuspension();
    let newer: ReturnType<typeof startNativeExecutionRun>;
    h.events.once('scene:loaded', () => { newer = startNativeExecutionRun(h.flow); h.flow.pause(); });
    try {
        const owner = captureNativeExecutionRunIdentity(h.flow)!;
        if (operation === 'add') h.scenes.addScene('A', [{ duration: 9, type: 'wait' }], owner);
        else h.scenes.loadScenes({ A: [{ duration: 9, type: 'wait' }] }, owner);
        expect(isNativeExecutionRunCurrent(newer!, h.flow)).toBe(true); expect(h.flow.isPaused).toBe(true);
        expect(h.scenes.readAuthoredUnit({ kind: 'scene', name: 'A' })).toEqual([{ duration: 0, type: 'wait' }]);
        h.gates[0](); await old;
    } finally { release(); }
});

it('guarded catalog replacement preserves a newer nested replacement instead of adopting its epoch', async () => {
    const h = await fixture(), catalog = h.scenes.getOwnedContent()!, schema = SchemaRegistry.get('wait')!;
    let once = true;
    SchemaRegistry.register('wait', schema.refine(() => {
        if (once) { once = false; catalog.replace({ kind: 'scene', name: 'A' }, [{ duration: 8, type: 'wait' }]); }
        return true;
    }));
    try {
        expect(catalog.replace({ kind: 'scene', name: 'A' }, [{ duration: 9, type: 'wait' }], () => true)).toBe(false);
        expect(catalog.read({ kind: 'scene', name: 'A' })).toEqual([{ duration: 8, type: 'wait' }]);
    } finally { SchemaRegistry.register('wait', schema); }
});

it('default catalog replacement retains its changed-during-admission exception', async () => {
    const h = await fixture(), catalog = h.scenes.getOwnedContent()!, schema = SchemaRegistry.get('wait')!;
    let once = true;
    SchemaRegistry.register('wait', schema.refine(() => {
        if (once) { once = false; catalog.replace({ kind: 'scene', name: 'A' }, [{ duration: 8, type: 'wait' }]); }
        return true;
    }));
    try {
        expect(() => catalog.replace({ kind: 'scene', name: 'A' }, [{ duration: 9, type: 'wait' }])).toThrow('changed during admission');
        expect(catalog.read({ kind: 'scene', name: 'A' })).toEqual([{ duration: 8, type: 'wait' }]);
    } finally { SchemaRegistry.register('wait', schema); }
});

it.each(['add', 'load'] as const)('%s current owner success preserves existing owned/legacy source behavior', async operation => {
    const h = await fixture(), catalog = h.scenes.getOwnedContent()!, script: Script = [{ duration: 9, type: 'wait' }];
    if (operation === 'add') {
        const epoch = catalog.epoch; h.scenes.addScene('A', script, () => true);
        expect(h.scenes.getOwnedContent()).toBe(catalog); expect(catalog.epoch).toBe(epoch + 1);
    } else {
        h.scenes.loadScenes({ A: script }, () => true); expect(h.scenes.getOwnedContent()).toBeUndefined();
        expect(() => catalog.read({ kind: 'scene', name: 'A' })).toThrow('closed');
    }
    expect(h.scenes.readAuthoredUnit({ kind: 'scene', name: 'A' })).toEqual(script);
});

it('false load ownership preserves the previous pending navigation without cancellation', async () => {
    const h = await fixture(), pending = h.scenes.jumpToScene('B');
    const navigation = h.scenes.getOwnedNavigation();
    h.scenes.loadScenes({}, () => false); expect(h.scenes.getOwnedNavigation()).toBe(navigation);
    h.gates[0](); await pending; expect(h.scenes.currentSceneName).toBe('B');
});

it('default invalid catalog admission preserves the original source and epoch', async () => {
    const h = await fixture(), catalog = h.scenes.getOwnedContent()!, epoch = catalog.epoch;
    expect(() => catalog.replace({ kind: 'scene', name: 'A' }, [{ duration: 'invalid', type: 'wait' }])).toThrow();
    expect(catalog.epoch).toBe(epoch); expect(catalog.read({ kind: 'scene', name: 'A' })).toEqual([{ duration: 0, type: 'wait' }]);
});
