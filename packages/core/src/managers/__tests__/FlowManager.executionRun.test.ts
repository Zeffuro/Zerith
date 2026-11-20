import { expect, it, vi } from 'vitest';

import type { CommandHandlerRegistry } from '../../interfaces/ICommandHandler';
import type { ExecutionEntryHold } from '../../runtime/executionEntryHold';
import type { NativeExecutionRun } from '../../runtime/executionRun';
import type { BaseCommand, ExecutionContext } from '../../types';

import { CallHandler } from '../../handlers/CallHandler';
import { ForHandler } from '../../handlers/ForHandler';
import { JumpHandler } from '../../handlers/JumpHandler';
import { SetHandler } from '../../handlers/SetHandler';
import { holdNativeExecutionEntry, isNativeExecutionEntryHoldCurrent } from '../../runtime/executionEntryHold';
import { captureNativeExecutionRun, isNativeExecutionRunCurrent, startNativeExecutionRun, stopNativeExecutionRun } from '../../runtime/executionRun';
import { SchemaRegistry } from '../../schemas';
import { EventBus } from '../EventBus';
import { FlowManager } from '../FlowManager';
import { SceneManager } from '../SceneManager';
import { StateManager } from '../StateManager';

function capture(h: Awaited<ReturnType<typeof fixture>>) {
    let context: ExecutionContext | undefined, lease: ExecutionEntryHold | undefined, run: NativeExecutionRun | undefined;
    h.events.once('flow:execution', entry => {
        context = entry; lease = holdNativeExecutionEntry(h.flow, entry);
        run = captureNativeExecutionRun(lease!, h.flow, entry);
    });
    h.flow.start();
    return { get context() { return context!; }, get lease() { return lease!; }, get run() { return run!; } };
}
async function fixture(script: BaseCommand[] = [{ duration: 0, type: 'wait' }, { duration: 1, type: 'wait' }]) {
    const events = new EventBus(), logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn() };
    const scenes = new SceneManager({ assets: { preloadSceneAssets: async () => {} }, events, logger });
    scenes.loadOwnedContent({ A: script, B: [{ duration: 2, type: 'wait' }] }); await scenes.jumpToScene('A');
    const handlers: CommandHandlerRegistry = new Map();
    const flow = new FlowManager({ events, handlers, logger: logger as never, scenes });
    const seen: ExecutionContext[] = [];
    flow.registerHandler({ autoNext: true, execute: (_command, context) => { if (context) seen.push(context); }, type: 'wait' });
    return { events, flow, handlers, logger, scenes, seen };
}
async function settle() { for (let index = 0; index < 160; index++) await Promise.resolve(); }

it('captures a real owned Flow/Scene run before entry release and stops an asynchronous prefix afterward', async () => {
    const h = await fixture(); let complete: (() => void) | undefined;
    h.flow.registerHandler({ autoNext: true, execute: (_command, context) => {
        h.seen.push(context!); return new Promise<void>(resolve => { complete = resolve; });
    }, type: 'wait' });
    try {
        const owned = capture(h); expect(owned.run).toBeDefined(); expect(isNativeExecutionRunCurrent(owned.run, h.flow)).toBe(true);
        owned.lease.release(); await settle(); expect(owned.lease.current()).toBe(false); expect(h.seen).toHaveLength(1);
        expect(isNativeExecutionRunCurrent(owned.run, h.flow)).toBe(true); expect(stopNativeExecutionRun(owned.run, h.flow)).toBe(true);
        complete!(); await settle(); expect(h.seen).toHaveLength(1); expect(h.flow.isStarted).toBe(false);
        expect(isNativeExecutionRunCurrent(owned.run, h.flow)).toBe(false); expect(stopNativeExecutionRun(owned.run, h.flow)).toBe(false);
    } finally { complete?.(); h.flow.destroy(); }
});

it('owns a native start blocked by a pre-existing foreign suspension before the first entry', async () => {
    const h = await fixture(), release = h.flow.acquireSuspension();
    try {
        const run = startNativeExecutionRun(h.flow)!;
        expect(run).toBeDefined(); await settle(); expect(h.seen).toHaveLength(0);
        expect(stopNativeExecutionRun(run, h.flow)).toBe(true); release(); await settle(); expect(h.seen).toHaveLength(0);
        await h.scenes.jumpToScene('A'); h.flow.start(); await settle(); expect(h.seen).toHaveLength(2);
    } finally { release(); h.flow.destroy(); }
});

it('preserves a foreign suspension when an after-release run stops and a newer playback starts', async () => {
    const h = await fixture(), owned = capture(h);
    let release: (() => void) | undefined;
    try {
        owned.lease.release(); release = h.flow.acquireSuspension(); await settle(); expect(h.seen).toHaveLength(0);
        expect(stopNativeExecutionRun(owned.run, h.flow)).toBe(true);
        await h.scenes.jumpToScene('A'); const next = startNativeExecutionRun(h.flow)!;
        await settle(); expect(h.seen).toHaveLength(0); expect(isNativeExecutionRunCurrent(next, h.flow)).toBe(true);
        release(); await settle(); expect(h.seen).toHaveLength(2);
    } finally { release?.(); h.flow.destroy(); }
});

it('keeps ownership across a manual pause without releasing unrelated entry holds', async () => {
    const h = await fixture(), owned = capture(h); let foreign: ExecutionEntryHold | undefined;
    try {
        expect(isNativeExecutionRunCurrent(owned.run, h.flow)).toBe(true);
        h.flow.pause(); owned.lease.release(); await settle(); expect(h.seen).toHaveLength(0);
        expect(isNativeExecutionRunCurrent(owned.run, h.flow)).toBe(true);
        h.events.once('flow:execution', context => { foreign = holdNativeExecutionEntry(h.flow, context); });
        h.flow.resume(); await settle(); expect(h.seen).toHaveLength(1); expect(foreign?.current()).toBe(true);
        expect(isNativeExecutionRunCurrent(owned.run, h.flow)).toBe(true);
        foreign!.release(); await settle(); expect(h.seen).toHaveLength(2);
    } finally { foreign?.release(); h.flow.destroy(); }
});

it('rejects copied and foreign proofs without reading structural lookalikes', async () => {
    const h = await fixture(), other = await fixture(), owned = capture(h);
    try {
        const read = vi.fn(() => true), fake = Object.defineProperty({}, 'current', { get: read });
        expect(captureNativeExecutionRun(fake, h.flow, owned.context)).toBeUndefined();
        expect(captureNativeExecutionRun(owned.lease, other.flow, owned.context)).toBeUndefined();
        expect(captureNativeExecutionRun(owned.lease, h.flow, { ...owned.context })).toBeUndefined();
        expect(isNativeExecutionRunCurrent({ ...owned.run }, h.flow)).toBe(false);
        expect(stopNativeExecutionRun(fake, h.flow)).toBe(false); expect(read).not.toHaveBeenCalled();
        expect(stopNativeExecutionRun(owned.run, other.flow)).toBe(false); expect(isNativeExecutionRunCurrent(owned.run, h.flow)).toBe(true);
        owned.lease.release(); await settle(); expect(captureNativeExecutionRun(owned.lease, h.flow, owned.context)).toBeUndefined();
    } finally { h.flow.destroy(); other.flow.destroy(); }
});

it('busy start retires cleanup authority while preserving the held resource and legacy pump', async () => {
    const h = await fixture(), owned = capture(h);
    try {
        const next = startNativeExecutionRun(h.flow)!;
        expect(owned.lease.current()).toBe(true); expect(isNativeExecutionEntryHoldCurrent(owned.lease, h.flow, owned.context)).toBe(false);
        expect(isNativeExecutionRunCurrent(owned.run, h.flow)).toBe(false); expect(stopNativeExecutionRun(owned.run, h.flow)).toBe(false);
        expect(captureNativeExecutionRun(owned.lease, h.flow, owned.context)).toBeUndefined();
        expect(isNativeExecutionRunCurrent(next, h.flow)).toBe(true);
        // Mirrors conditional debugger cleanup: stale native validation releases its resource only.
        if (isNativeExecutionEntryHoldCurrent(owned.lease, h.flow, owned.context)) h.flow.stop();
        owned.lease.release(); await settle(); expect(h.seen).toHaveLength(2); expect(h.flow.isStarted).toBe(true);
        expect(isNativeExecutionRunCurrent(next, h.flow)).toBe(true);
    } finally { h.flow.destroy(); }
});

it('a start receipt cannot adopt a synchronously reentrant newer start', async () => {
    const h = await fixture(); let newer: NativeExecutionRun | undefined;
    h.events.once('flow:execution', () => { newer = startNativeExecutionRun(h.flow); });
    try {
        const old = startNativeExecutionRun(h.flow)!;
        expect(old).toBeDefined(); expect(newer).toBeDefined(); expect(isNativeExecutionRunCurrent(old, h.flow)).toBe(false);
        expect(stopNativeExecutionRun(old, h.flow)).toBe(false); expect(isNativeExecutionRunCurrent(newer!, h.flow)).toBe(true);
        await settle(); expect(h.seen).toHaveLength(2);
    } finally { h.flow.destroy(); }
});

it.each(['stop', 'reset', 'destroy'] as const)('%s invalidates a released proof before later same-Flow work', async operation => {
    const h = await fixture(), owned = capture(h);
    try {
        owned.lease.release(); await settle(); h.flow[operation](); expect(isNativeExecutionRunCurrent(owned.run, h.flow)).toBe(false);
        if (operation === 'destroy') { expect(startNativeExecutionRun(h.flow)).toBeUndefined(); return; }
        await h.scenes.jumpToScene('A'); const newer = startNativeExecutionRun(h.flow)!;
        expect(stopNativeExecutionRun(owned.run, h.flow)).toBe(false); expect(isNativeExecutionRunCurrent(newer, h.flow)).toBe(true);
        await settle(); expect(h.seen).toHaveLength(4);
    } finally { h.flow.destroy(); }
});

it.each(['scene', 'macro', 'catalog', 'close', 'reload', 'legacy', 'handler', 'unregister', 'resetHandlers', 'destroyHandlers', 'registry', 'schema'] as const)('%s source or handler lifetime change invalidates released run ownership', async operation => {
    const h = await fixture(), owned = capture(h), schema = SchemaRegistry.get('wait')!;
    try {
        owned.lease.release(); await settle(); expect(isNativeExecutionRunCurrent(owned.run, h.flow)).toBe(true);
        if (operation === 'scene') h.scenes.addScene('A', [{ duration: 3, type: 'wait' }]);
        if (operation === 'macro') h.scenes.registerTemplate('M', [{ duration: 3, type: 'wait' }]);
        if (operation === 'catalog') h.scenes.getOwnedContent()!.replace({ kind: 'scene', name: 'A' }, [{ duration: 3, type: 'wait' }]);
        if (operation === 'close') h.scenes.getOwnedContent()!.close();
        if (operation === 'reload') h.scenes.loadOwnedContent({ A: [{ duration: 3, type: 'wait' }] });
        if (operation === 'legacy') h.scenes.loadScenes({ A: [{ duration: 3, type: 'wait' }] });
        if (operation === 'handler') h.flow.registerHandler({ execute() {}, type: 'custom' });
        if (operation === 'unregister') await h.flow.unregisterHandler('wait');
        if (operation === 'resetHandlers') h.flow.resetHandlers();
        if (operation === 'destroyHandlers') h.flow.destroyHandlers();
        if (operation === 'registry') h.handlers.set('wait', { execute() {}, type: 'wait' });
        if (operation === 'schema') SchemaRegistry.register('wait', schema);
        expect(isNativeExecutionRunCurrent(owned.run, h.flow)).toBe(false); expect(stopNativeExecutionRun(owned.run, h.flow)).toBe(false);
    } finally { if (operation === 'schema') SchemaRegistry.register('wait', schema); h.flow.destroy(); }
});

it.each(['flow', 'scene', 'catalog', 'ownReset', 'prototypeReset', 'ownStop', 'prototypeStop', 'ownStart', 'prototypeStart'] as const)('%s replacement refuses native cancellation without invoking replacements and cannot revive after observed repair', async operation => {
    const foreign = vi.fn(), h = await fixture(), owned = capture(h);
    let key: string | undefined, target: object = FlowManager.prototype;
    if (operation === 'flow' || operation.startsWith('own')) target = h.flow;
    if (operation === 'scene') target = h.scenes;
    if (operation === 'catalog') target = h.scenes.getOwnedContent()!;
    if (operation.endsWith('Reset')) key = 'reset';
    if (operation.endsWith('Stop')) key = 'stop';
    if (operation.endsWith('Start')) key = 'start';
    const descriptor = key ? Object.getOwnPropertyDescriptor(target, key) : undefined, prototype = Object.getPrototypeOf(target) as object;
    try {
        owned.lease.release(); await settle();
        if (key) Object.defineProperty(target, key, { configurable: true, get: foreign });
        else Object.setPrototypeOf(target, {});
        expect(stopNativeExecutionRun(owned.run, h.flow)).toBe(false); expect(foreign).not.toHaveBeenCalled();
        expect(startNativeExecutionRun(h.flow)).toBeUndefined(); expect(foreign).not.toHaveBeenCalled();
        if (key) { if (descriptor) Object.defineProperty(target, key, descriptor); else Reflect.deleteProperty(target, key); }
        else Object.setPrototypeOf(target, prototype);
        expect(isNativeExecutionRunCurrent(owned.run, h.flow)).toBe(false);
    } finally {
        if (key) { if (descriptor) Object.defineProperty(target, key, descriptor); else Reflect.deleteProperty(target, key); }
        else Object.setPrototypeOf(target, prototype);
        h.flow.destroy();
    }
});

it('run proof remains current across actual macro tail, Jump B and repeated loop entries', async () => {
    const h = await fixture([{ name: 'M', type: 'call' }]);
    h.scenes.registerTemplate('M', [{ to: 'B', type: 'jump' }, { body: [{ duration: 0, type: 'wait' }], from: 0, iterator: 'i', to: 1, type: 'for' }, { duration: 3, type: 'wait' }]);
    h.flow.registerHandlers([new CallHandler(h.logger as never, h.scenes, h.flow), new ForHandler(h.flow), new SetHandler(new StateManager(h.events)), new JumpHandler(h.scenes)]);
    const checks: boolean[] = [], owned = capture(h);
    h.events.on('flow:execution', () => { checks.push(isNativeExecutionRunCurrent(owned.run, h.flow)); });
    try {
        owned.lease.release(); await settle();
        expect(h.seen.map(context => context.executionScene)).toEqual(['B', 'B', 'B', 'B']);
        expect(h.seen.slice(0, 2).map(context => context.provenance.iterations.at(-1)?.value)).toEqual([0, 1]);
        expect(checks.length).toBeGreaterThan(5); expect(checks.every(Boolean)).toBe(true);
        expect(isNativeExecutionRunCurrent(owned.run, h.flow)).toBe(true); expect(h.logger.error).not.toHaveBeenCalled();
    } finally { h.flow.destroy(); }
});

it('retires handler reset and registration ownership before metadata or cleanup callbacks', async () => {
    const h = await fixture(); let run = startNativeExecutionRun(h.flow)!;
    try {
        await settle(); h.flow.registerHandler({ execute() {}, get type() { expect(isNativeExecutionRunCurrent(run, h.flow)).toBe(false); return 'custom'; } });
        run = startNativeExecutionRun(h.flow)!;
        h.flow.registerHandler({ execute() {}, reset() { expect(isNativeExecutionRunCurrent(run, h.flow)).toBe(false); }, type: 'custom' });
        run = startNativeExecutionRun(h.flow)!; h.flow.resetHandlers();
    } finally { h.flow.destroy(); }
});

it('retires catalog ownership before schema callbacks during a later catalog replacement', async () => {
    const h = await fixture(), schema = SchemaRegistry.get('wait')!;
    let mutating = false, run: NativeExecutionRun | undefined;
    SchemaRegistry.register('wait', schema.refine(() => {
        if (mutating) expect(isNativeExecutionRunCurrent(run!, h.flow)).toBe(false);
        return true;
    }));
    try {
        run = startNativeExecutionRun(h.flow); await settle(); expect(run).toBeDefined();
        mutating = true; h.scenes.getOwnedContent()!.replace({ kind: 'scene', name: 'A' }, [{ duration: 3, type: 'wait' }]);
        expect(stopNativeExecutionRun(run!, h.flow)).toBe(false);
    } finally { SchemaRegistry.register('wait', schema); h.flow.destroy(); }
});

it('does not dispatch a foreign or legacy source through native start admission', async () => {
    const h = await fixture(), replacement = vi.fn();
    try {
        expect(startNativeExecutionRun({ start: replacement })).toBeUndefined(); expect(replacement).not.toHaveBeenCalled();
        h.scenes.loadScenes({ A: [{ duration: 0, type: 'wait' }] }); await h.scenes.jumpToScene('A');
        expect(startNativeExecutionRun(h.flow)).toBeUndefined(); expect(h.flow.isStarted).toBe(false); expect(h.seen).toHaveLength(0);
    } finally { h.flow.destroy(); }
});
