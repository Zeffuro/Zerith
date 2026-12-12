import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import type { BaseCommand } from '../../types';

import { BlockHandler } from '../../handlers/BlockHandler';
import { CallHandler } from '../../handlers/CallHandler';
import { ForHandler } from '../../handlers/ForHandler';
import { EventBus } from '../../managers/EventBus';
import { FlowManager } from '../../managers/FlowManager';
import { SceneManager } from '../../managers/SceneManager';
import { SchemaRegistry } from '../../schemas';
import { unknownProvenance } from '../commandProvenance';
import { OwnedContinuationCheckpoints } from '../ownedCheckpointPool';
import { OwnedContentCatalog } from '../ownedContent';
import { admitLiveOwnedContinuation, admitOwnedContinuation, createOwnedCheckpointExport, queueForOwnedContinuation } from '../ownedContinuation';
import { OwnedCommandQueue } from '../ownedQueue';
import { captureOwnedScene, createOwnedRootLayout, readOwnedScene } from '../ownedSceneLayout';

const line = (text: string): BaseCommand => ({ lineId: 'shared', speaker: '', text, type: 'dialogue' });
async function runtime(sceneInput?: Record<string, BaseCommand[]>, macroInput?: Record<string, BaseCommand[]>) {
    const scenesInput = sceneInput ?? { A: [{ name: 'outer', type: 'call' }], B: [line('B root')] };
    const macros = macroInput ?? { inner: [{ to: 'B', type: 'jump' }, line('first'), line('tail')],
        outer: [{ commands: [{ name: 'inner', type: 'call' }], type: 'block' }, line('outer tail')] };
    const catalog = new OwnedContentCatalog(scenesInput, macros);
    const events = new EventBus();
    const logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn() };
    const scenes = new SceneManager({ assets: { preloadSceneAssets: async () => {} }, events, logger });
    scenes.loadScenes(scenesInput);
    for (const [name, commands] of Object.entries(macros)) scenes.registerTemplate(name, commands);
    await scenes.jumpToScene('A');
    const flow = new FlowManager({ events, handlers: new Map(), logger: logger as never, scenes });
    flow.registerHandlers([new CallHandler(logger as never, scenes, flow), new BlockHandler(flow), new ForHandler(flow),
        { autoNext: false, execute: () => {}, type: 'dialogue' }, { autoNext: false, execute: () => {}, type: 'choice' },
        { autoNext: true, execute: async command => { await scenes.jumpToScene(String(command.to)); }, type: 'jump' },
        { autoNext: true, execute: () => {}, type: 'set' }]);
    flow.start(); for (let index = 0; index < 60; index++) await Promise.resolve();
    const saved = flow.captureSaveContinuation();
    const admission = admitOwnedContinuation(catalog, scenes.currentSceneName, saved);
    const pool = new OwnedContinuationCheckpoints(catalog);
    return { admission, catalog, flow, macros, pool, saved, scenes, scenesInput };
}
afterEach(() => { vi.restoreAllMocks(); Reflect.deleteProperty(SchemaRegistry.schemas, 'plugin.ownedCheck'); });

describe('owned authored content admission', () => {
    it('detaches aliases, opaque payloads and special own keys without freezing caller data', () => {
        const command = JSON.parse('{"type":"plugin.opaque","__proto__":{"kept":"雪"},"commands":[{"arbitrary":true}]}') as BaseCommand;
        const source = [command]; const scenes = { A: source };
        const catalog = new OwnedContentCatalog(scenes);
        const owned = catalog.read({ kind: 'scene', name: 'A' })!;
        expect(owned).toEqual(source); expect(owned).not.toBe(source); expect(owned[0]).not.toBe(command);
        expect(Object.isFrozen(scenes)).toBe(false); expect(Object.isFrozen(source)).toBe(false); expect(Object.isFrozen(command)).toBe(false);
        command.type = 'changed'; source.push(line('later')); scenes.A = [];
        expect(owned[0].type).toBe('plugin.opaque'); expect(owned).toHaveLength(1);
        expect(Object.hasOwn(owned[0], '__proto__')).toBe(true);
        expect(() => { owned[0].type = 'mutated'; }).toThrow();
        expect(() => owned.push(line('mutated'))).toThrow();
    });

    it('rejects cycles, accessors, invalid loops and oversized content without evaluating getters', () => {
        const getter = vi.fn(() => 'no'); const command = { type: 'plugin.opaque' };
        Object.defineProperty(command, 'payload', { enumerable: true, get: getter });
        expect(() => new OwnedContentCatalog({ A: [command] })).toThrow(); expect(getter).not.toHaveBeenCalled();
        const cyclic: BaseCommand = { type: 'plugin.opaque' }; cyclic.self = cyclic;
        expect(() => new OwnedContentCatalog({ A: [cyclic] })).toThrow();
        expect(() => new OwnedContentCatalog({ A: [{ from: 0, step: 0, to: 1, type: 'for' }] })).toThrow();
        expect(() => new OwnedContentCatalog({ A: [{ payload: 'x'.repeat(4 * 1024 * 1024), type: 'plugin.opaque' }] })).toThrow();
    });

    it('invalidates scopes on current scene, all templates and referenced A replacements while ignoring unrelated scenes', () => {
        const catalog = new OwnedContentCatalog({ A: [line('A')], B: [line('B')], unused: [] }, { macro: [line('M')] });
        const a = catalog.version({ kind: 'scene', name: 'A' })!;
        const scope = catalog.captureScope('B', [a]);
        catalog.replace({ kind: 'scene', name: 'unused' }, [line('changed')]); expect(catalog.isCurrent(scope)).toBe(true);
        catalog.replace({ kind: 'scene', name: 'A' }, [line('new A')]); expect(catalog.isCurrent(scope)).toBe(false);
        expect(() => catalog.captureScope('B', [a])).toThrow(/replaced/);
        const next = catalog.captureScope('B', []);
        catalog.replace({ kind: 'macro', name: 'unused-new' }, []); expect(catalog.isCurrent(next)).toBe(false);
        const current = catalog.captureScope('B', []);
        catalog.replace({ kind: 'scene', name: 'B' }, [line('new B')]); expect(catalog.isCurrent(current)).toBe(false);
    });

    it('fences reentrant replacement and freshly validates mutable refinements on each admission', () => {
        let valid = true; let mutate: (() => void) | undefined;
        SchemaRegistry.register('plugin.ownedCheck', z.object({ type: z.literal('plugin.ownedCheck') }).refine(() => { mutate?.(); return valid; }));
        const catalog = new OwnedContentCatalog({ A: [] });
        valid = false; expect(() => catalog.replace({ kind: 'scene', name: 'A' }, [{ type: 'plugin.ownedCheck' }])).toThrow();
        expect(catalog.read({ kind: 'scene', name: 'A' })).toEqual([]);
        valid = true; mutate = () => { mutate = undefined; catalog.replace({ kind: 'scene', name: 'other' }, []); };
        expect(() => catalog.replace({ kind: 'scene', name: 'A' }, [{ type: 'plugin.ownedCheck' }])).toThrow(/changed during admission/);
        expect(catalog.read({ kind: 'scene', name: 'A' })).toEqual([]);
    });
});

describe('owned continuation-only checkpoint prerequisites', () => {
    it('preserves real nested macro A-tail ownership after jumping to B and rejects replacement of A or an old callsite macro', async () => {
        const context = await runtime(); const handle = context.pool.capture(context.admission);
        const saved = context.pool.materialize(handle);
        expect(saved.replay?.command.text).toBe('first');
        expect(saved.provenance?.replay?.frames.map(frame => frame.macro)).toEqual(['outer', 'inner']);
        expect(saved.provenance?.replay?.origin).toMatchObject({ address: { unit: { kind: 'macro', name: 'inner' } } });
        context.catalog.replace({ kind: 'scene', name: 'unused' }, []);
        expect(context.pool.materialize(handle).replay?.command.text).toBe('first');
        context.catalog.replace({ kind: 'scene', name: 'A' }, [{ name: 'different', type: 'call' }]);
        expect(() => context.pool.materialize(handle)).toThrow(/replaced/);
        expect(() => context.pool.capture(context.admission)).toThrow(/replaced/);
        const other = await runtime(); const old = other.pool.capture(other.admission);
        other.catalog.replace({ kind: 'macro', name: 'outer' }, [line('new outer')]);
        expect(() => other.pool.materialize(old)).toThrow(/replaced/);
    });

    it('shares a ten-thousand-command queue chunk across cursor advances without serializing the suffix', () => {
        const catalog = new OwnedContentCatalog({ A: [] });
        const queue = new OwnedCommandQueue(catalog);
        const command = { type: 'plugin.external' };
        queue.prepend(Array.from({ length: 10_000 }, () => ({ command, dependencies: [], provenance: unknownProvenance('external') })));
        const first = queue.snapshot(); const resource = queue.resources()[0];
        const json = vi.spyOn(JSON, 'stringify');
        for (let index = 0; index < 1000; index++) { queue.shift(); queue.snapshot(); }
        expect(json).not.toHaveBeenCalled(); json.mockRestore();
        expect(queue.resources()[0]).toBe(resource); expect(queue.length).toBe(9000);
        expect(queue.entries(first)).toHaveLength(10_000); expect(Object.isFrozen(command)).toBe(false);
        queue.restore(first); expect(queue.length).toBe(10_000);
    }, 30_000);

    it('pins admitted root versions even before a replay or injected entry exists', () => {
        const catalog = new OwnedContentCatalog({ A: [line('before')] });
        const primary = { injectedCommands: [], nextIndex: 0, runtimeScript: [{ command: line('before'), kind: 'original' as const, originalIndex: 0 }], sourceFingerprint: catalog.fingerprint('A') };
        const admission = admitOwnedContinuation(catalog, 'A', primary);
        const pool = new OwnedContinuationCheckpoints(catalog); const old = pool.capture(admission);
        catalog.replace({ kind: 'scene', name: 'A' }, [line('after')]);
        expect(() => pool.capture(admission)).toThrow(/replaced/);
        expect(() => pool.materialize(old)).toThrow(/replaced/);
    });

    it('pins immutable generated loop queue suffixes with distinct iteration metadata and independent cursors', async () => {
        const context = await runtime({ A: [{ name: 'loop', type: 'call' }] }, { loop: [{ body: [line('body')], from: 0, to: 2, type: 'for' }] });
        const queue = queueForOwnedContinuation(context.admission); const first = queue.snapshot();
        const checkpoint = context.pool.capture(context.admission);
        const head = queue.shift(); expect(head?.provenance.origin.kind).toBe('generated');
        expect(head?.provenance.iterations[0].index).toBe(1);
        expect(Object.isFrozen(head?.command)).toBe(true);
        queue.shift(); const second = context.pool.capture(context.admission);
        expect(context.pool.materialize(checkpoint).injectedCommands.length).toBe(context.saved.injectedCommands.length);
        expect(context.pool.materialize(second).injectedCommands.length).toBe(context.saved.injectedCommands.length - 2);
        queue.restore(first); expect(queue.length).toBe(context.saved.injectedCommands.length);
    });

    it('retains pending nested macro choice provenance and opaque unknown command payloads', async () => {
        const context = await runtime({ A: [{ name: 'outer', type: 'call' }] }, { inner: [{ options: [{ commands: [line('selected')], label: 'Pick' }], type: 'choice' }], outer: [{ name: 'inner', type: 'call' }] });
        const result = context.pool.materialize(context.pool.capture(context.admission));
        expect(result.replay?.kind).toBe('choice'); expect(result.provenance?.replay?.frames.map(frame => frame.macro)).toEqual(['outer', 'inner']);
        const opaque = await runtime({ A: [line('held'), { commands: [{ arbitrary: 'payload' }], type: 'plugin.opaque' }] }, {});
        const saved = opaque.pool.materialize(opaque.pool.capture(opaque.admission));
        expect(saved.runtimeScript[1].command.commands).toEqual([{ arbitrary: 'payload' }]);
    });

    it('reuses live export layout proofs while charging every frame and detaching its result', () => {
        const catalog = new OwnedContentCatalog({ A: [line('first'), { ...line('long'), padding: Array.from({ length: 60_000 }, () => 0) }] });
        const scene = captureOwnedScene(createOwnedRootLayout(catalog, 'A'), 1);
        const pool = new OwnedContinuationCheckpoints(catalog);
        const queue = new OwnedCommandQueue(catalog);
        const capture = () => pool.capture(admitLiveOwnedContinuation(scene, queue, readOwnedScene(scene).layout.entries[0], 1));
        const batch = createOwnedCheckpointExport(), first = capture();
        const baseline = pool.materialize(first);
        const materialized = pool.materialize(first, batch);
        expect(materialized).toEqual(baseline);
        expect(materialized.provenance?.replay?.origin.kind).toBe('authored');
        materialized.runtimeScript[0].command.text = 'local edit';
        expect(pool.materialize(first, batch)).toEqual(baseline);

        const nativeSome = Object.getOwnPropertyDescriptor(Array.prototype, 'some')!.value as typeof Array.prototype.some;
        const alteredSome = vi.spyOn(Array.prototype, 'some').mockImplementation(function (this: unknown[], callback, thisArgument: unknown) {
            return this.includes('originalIndex') || nativeSome.call(this, callback, thisArgument);
        });
        try {
            expect(() => pool.materialize(first)).toThrow(/no longer validates/);
            expect(() => pool.materialize(first, batch)).toThrow(/no longer validates/);
        } finally { alteredSome.mockRestore(); }

        queue.prepend([{ command: { ...line('tail'), padding: Array.from({ length: 145_000 }, () => 0) }, dependencies: [], provenance: unknownProvenance('test') }]);
        const oversizedTail = capture();
        expect(() => pool.materialize(oversizedTail, batch)).toThrow(/no longer validates/);
        expect(() => pool.materialize(oversizedTail)).toThrow(/no longer validates/);

        const schema = SchemaRegistry.get('dialogue')!;
        SchemaRegistry.register('dialogue', schema.refine(() => false));
        try { expect(() => pool.materialize(first, batch)).toThrow(/no longer validates/); }
        finally { SchemaRegistry.register('dialogue', schema); }
    });

    it('does no schema calls or chapter serialization during capture but revalidates changed refinement closures before materialization', async () => {
        let valid = true;
        SchemaRegistry.register('plugin.ownedCheck', z.object({ type: z.literal('plugin.ownedCheck') }).refine(() => valid));
        const context = await runtime({ A: [{ name: 'macro', type: 'call' }] }, { macro: [line('held'), { type: 'plugin.ownedCheck' }] });
        valid = false; const revision = SchemaRegistry.revision;
        const schema = vi.spyOn(SchemaRegistry, 'getCommandSchema'); const json = vi.spyOn(JSON, 'stringify');
        const handle = context.pool.capture(context.admission);
        expect(schema).not.toHaveBeenCalled(); expect(json).not.toHaveBeenCalled(); schema.mockRestore(); json.mockRestore();
        expect(SchemaRegistry.revision).toBe(revision);
        expect(() => context.pool.materialize(handle)).toThrow(/no longer validates/);
    });

    it('rejects foreign admissions, unit versions, cursors, expired handles and mixed newly admitted queue chunks', async () => {
        const first = await runtime(); const second = await runtime();
        expect(() => first.pool.capture(second.admission)).toThrow(/another catalog/);
        expect(() => first.pool.capture({})).toThrow(/foreign/);
        const handle = first.pool.capture(first.admission);
        expect(() => second.pool.materialize(handle)).toThrow(/foreign/);
        const queue = queueForOwnedContinuation(first.admission);
        expect(() => queue.restore(queueForOwnedContinuation(second.admission).snapshot())).toThrow(/foreign/);
        expect(() => queue.prepend([{ command: line('external'), dependencies: [second.catalog.version({ kind: 'scene', name: 'A' })!], provenance: unknownProvenance('external') }])).toThrow(/foreign/);
        queue.prepend([{ command: line('external'), dependencies: [], provenance: unknownProvenance('external') }]);
        expect(() => first.pool.capture(first.admission)).toThrow(/New queue chunks/);
        first.pool.release(handle); expect(() => first.pool.materialize(handle)).toThrow(/expired/);
    });

    it('evicts at128 with shared logical resources and releases resources', async () => {
        const context = await runtime(); const oldest = context.pool.capture(context.admission); const bytes = context.pool.stats.logicalBytes;
        for (let index = 0; index < 200; index++) context.pool.capture(context.admission);
        expect(context.pool.stats.checkpoints).toBe(128); expect(context.pool.stats.logicalBytes).toBe(bytes);
        expect(() => context.pool.materialize(oldest)).toThrow(/expired/);
        context.pool.clear(); expect(context.pool.stats).toEqual({ checkpoints: 0, logicalBytes: 0, resources: 0 });
        const small = new OwnedContinuationCheckpoints(context.catalog, { maxBytes: 1 });
        expect(() => small.capture(context.admission)).toThrow(/budget/); expect(small.stats.checkpoints).toBe(0);
    });

    it('rejects an oversized candidate before evicting a valid retained checkpoint', async () => {
        const context = await runtime({ A: [line('small')], B: [line('x'.repeat(20_000))] }, {});
        const pool = new OwnedContinuationCheckpoints(context.catalog, { maxBytes: 2000 });
        const kept = pool.capture(context.admission);
        const before = pool.stats;
        context.flow.stop(); await context.scenes.jumpToScene('B'); context.flow.start();
        for (let index = 0; index < 20; index++) await Promise.resolve();
        const large = admitOwnedContinuation(context.catalog, 'B', context.flow.captureSaveContinuation());
        expect(() => pool.capture(large)).toThrow(/budget/);
        expect(pool.stats).toEqual(before); expect(pool.materialize(kept).replay?.command.text).toBe('small');
    });

    it('retires materialization if a schema callback clears the pool or replaces content', async () => {
        let mutate: (() => void) | undefined;
        SchemaRegistry.register('plugin.ownedCheck', z.object({ type: z.literal('plugin.ownedCheck') }).refine(() => { mutate?.(); return true; }));
        const context = await runtime({ A: [{ name: 'macro', type: 'call' }] }, { macro: [line('held'), { type: 'plugin.ownedCheck' }] });
        const handle = context.pool.capture(context.admission);
        mutate = () => context.pool.clear(); expect(() => context.pool.materialize(handle)).toThrow(/ownership changed/);
        mutate = undefined; const next = context.pool.capture(context.admission);
        mutate = () => { mutate = undefined; context.catalog.replace({ kind: 'macro', name: 'unused' }, []); };
        expect(() => context.pool.materialize(next)).toThrow(/Ownership changed/);
    });

    it('snapshots imported replay data before schema callbacks can mutate the caller alias', () => {
        const previous = SchemaRegistry.get('dialogue')!;
        let count = 0; let mutate: (() => void) | undefined;
        SchemaRegistry.register('dialogue', previous.refine(() => { if (++count === 2) mutate?.(); return true; }));
        try {
            const catalog = new OwnedContentCatalog({ A: [line('first')] });
            const replay = line('first');
            const input = { injectedCommands: [], nextIndex: 1, replay: { command: replay, kind: 'dialogue' as const },
                runtimeScript: [{ command: line('first'), kind: 'original' as const, originalIndex: 0 }], sourceFingerprint: catalog.fingerprint('A') };
            count = 0; mutate = () => { replay.text = 17; };
            const admission = admitOwnedContinuation(catalog, 'A', input);
            mutate = undefined;
            const pool = new OwnedContinuationCheckpoints(catalog);
            expect(pool.materialize(pool.capture(admission)).replay?.command.text).toBe('first');
            expect(replay.text).toBe(17);
        } finally { SchemaRegistry.register('dialogue', previous); }
    });

    it('keeps untrusted primary validation and rejects duplicated original indices and forged caller versions', async () => {
        const context = await runtime(); const invalid = structuredClone(context.saved);
        invalid.nextIndex = -1; expect(() => admitOwnedContinuation(context.catalog, 'B', invalid)).toThrow(/invalid/);
        const duplicate = structuredClone(context.saved);
        duplicate.runtimeScript.push(duplicate.runtimeScript[0]);
        expect(() => admitOwnedContinuation(context.catalog, 'B', duplicate)).toThrow(/layout/);
        const scope = context.catalog.captureScope('B', []);
        expect(context.catalog.isCurrent({ ...scope })).toBe(false);
        expect(() => context.catalog.captureScope('B', [{}])).toThrow(/foreign/);
    });
});
