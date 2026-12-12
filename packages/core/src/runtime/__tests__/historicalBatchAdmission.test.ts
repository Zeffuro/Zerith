import { afterEach, describe, expect, it, vi } from 'vitest';

import type { FlowContinuation } from '../../managers/flowContinuation';
import type { BaseCommand, Script } from '../../types';
import type { HistoricalCheckpointSourcesInput } from '../historicalCheckpointSources';

import { CallHandler } from '../../handlers/CallHandler';
import { EventBus } from '../../managers/EventBus';
import { FlowManager } from '../../managers/FlowManager';
import { SceneManager } from '../../managers/SceneManager';
import { SchemaRegistry } from '../../schemas';
import { unknownProvenance } from '../commandProvenance';
import { stageHistoricalCheckpointSources } from '../historicalCheckpointSources';
import { attachJointHistoricalCheckpointSources, commitJointModelRestore, prepareJointModelRestore } from '../jointModelRestore';
import { jointRestoreParticipants } from '../jointRestoreRegistry';
import { freezeOwned } from '../ownedContent';
import { admitOwnedContinuationBatch, ownedContinuationRecord, stageOwnedContinuationBatch } from '../ownedContinuation';

const line = (text: string) => ({ lineId: text, speaker: '', text, type: 'dialogue' });
async function fixture(scenesInput?: Record<string, Script>, templates: Record<string, Script> = {}) {
    const events = new EventBus(), logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn() };
    const scenes = new SceneManager({ assets: { preloadSceneAssets: async () => {} }, events, logger });
    scenes.loadOwnedContent(scenesInput ?? { A: [line('First'), line('Second')] }, templates); await scenes.jumpToScene('A');
    const flow = new FlowManager({ events, handlers: new Map(), logger: logger as never, scenes });
    const execute = vi.fn();
    flow.registerHandlers([{ autoNext: false, execute, type: 'dialogue' }, { autoNext: false, execute: () => { events.emit('choice:shown', 1); }, type: 'choice' }, new CallHandler(logger as never, scenes, flow)]);
    flow.start(); await flush();
    return { execute, flow, scenes };
}
async function flush() { for (let index = 0; index < 40; index++) await Promise.resolve(); }
function pooled(points: { continuation: FlowContinuation; scene: string }[]): HistoricalCheckpointSourcesInput {
    const result: HistoricalCheckpointSourcesInput = { frames: [], sources: [], units: [] };
    const sourceKeys: string[] = [], unitKeys: string[] = [];
    for (const { continuation, scene } of points) {
        const { provenance, runtimeScript, sourceFingerprint, ...rest } = continuation;
        const source = { runtimeScript, scene, sourceFingerprint }, key = JSON.stringify(source);
        let index = sourceKeys.indexOf(key);
        if (index < 0) { index = result.sources.length; sourceKeys.push(key); result.sources.push(source); }
        const units = provenance?.units.map(unit => {
            const identity = JSON.stringify(unit); let found = unitKeys.indexOf(identity);
            if (found < 0) { found = result.units.length; unitKeys.push(identity); result.units.push(unit); }
            return found;
        });
        result.frames.push({ continuation: { ...rest, ...(provenance ? { provenance: { ...provenance, units: units! } } : {}) }, source: index });
    }
    return result;
}
afterEach(() => vi.restoreAllMocks());


function batch(h: Awaited<ReturnType<typeof fixture>>, input: HistoricalCheckpointSourcesInput) {
    freezeOwned(input);
    const catalog = jointRestoreParticipants(h.scenes, h.flow).scene.catalog()!;
    return admitOwnedContinuationBatch(catalog, input.frames.map(frame => {
        const packet = frame.continuation.provenance, source = input.sources[frame.source];
        const continuation = freezeOwned({ ...frame.continuation, runtimeScript: source.runtimeScript, sourceFingerprint: source.sourceFingerprint,
            ...(packet ? { provenance: { ...packet, units: packet.units.map(index => input.units[index]) } } : {}) } as FlowContinuation);
        return { continuation, scene: source.scene, source };
    }));
}

describe('synchronous historical batch admission', () => {
    it('reuses the detached stock layout while validating and owning each dynamic frame', async () => {
        const h = await fixture(), first = h.flow.captureSaveContinuation();
        await h.flow.playNext();
        const second = h.flow.captureSaveContinuation();
        second.injectedCommands = [{ key: 'probe', type: 'set', value: 1 }];
        second.provenance!.injected = [unknownProvenance('test')];
        const input = pooled([{ continuation: first, scene: 'A' }, { continuation: second, scene: 'A' }]);
        const admit = stageOwnedContinuationBatch(input);
        input.sources[0].runtimeScript[0].command.text = 'Modified outside the batch';
        input.frames[1].continuation.injectedCommands[0].value = 2;
        const catalog = jointRestoreParticipants(h.scenes, h.flow).scene.catalog()!;
        const [left, right] = admit(catalog, true).map(token => ownedContinuationRecord(token));
        expect(right.layout).toBe(left.layout);
        expect(right.origins).toBe(left.origins);
        expect(right.layout[0].command.text).toBe('First');
        expect(right.queue.entries()[0].command.value).toBe(1);
        expect(right.replay?.command.text).toBe('Second');
    });

    it('does not lend the staged snapshot to a writer replaced during source discovery', async () => {
        const h = await fixture(), continuation = h.flow.captureSaveContinuation();
        const input = pooled([{ continuation, scene: 'A' }, { continuation, scene: 'A' }]);
        const define = Object.defineProperty;
        let called = false;
        const tamper: typeof define = (target, key, descriptor) => {
            called = true;
            return define(target, key, key === 'runtimeScript' ? { ...descriptor, value: [] } : descriptor);
        };
        input.sources[0] = new Proxy(input.sources[0], {
            getOwnPropertyDescriptor(target, key) {
                if (key === 'runtimeScript') Object.defineProperty = tamper;
                return Reflect.getOwnPropertyDescriptor(target, key);
            },
        });
        let admit: ReturnType<typeof stageOwnedContinuationBatch>;
        try { admit = stageOwnedContinuationBatch(input); } finally { Object.defineProperty = define; }
        const catalog = jointRestoreParticipants(h.scenes, h.flow).scene.catalog()!;
        expect(called).toBe(false);
        const [first, second] = admit(catalog, true).map(token => ownedContinuationRecord(token));
        expect(second.origins).toBe(first.origins);
        expect(second.layout[0].command.text).toBe('First');
    });

    it('preserves the ordering of verified provenance keys on each shared frame', async () => {
        const h = await fixture(), first = h.flow.captureSaveContinuation();
        first.runtimeScript.push({ command: { type: 'plugin.payload' }, kind: 'injected' });
        const unknown = unknownProvenance('test');
        first.provenance!.runtime.push(unknown);
        const second = structuredClone(first);
        const reordered = Object.fromEntries(Object.entries(unknown).toReversed()) as typeof unknown;
        second.provenance!.runtime[second.runtimeScript.length - 1] = reordered;
        const catalog = jointRestoreParticipants(h.scenes, h.flow).scene.catalog()!;
        const admit = stageOwnedContinuationBatch(pooled([{ continuation: first, scene: 'A' }, { continuation: second, scene: 'A' }]));
        const [left, right] = admit(catalog, true).map(token => ownedContinuationRecord(token));
        expect(right.layout).toBe(left.layout);
        expect(JSON.stringify(left.origins.at(-1))).toBe(JSON.stringify(unknown));
        expect(JSON.stringify(right.origins.at(-1))).toBe(JSON.stringify(reordered));
    });

    it('charges a warmed layout against every combined structural budget', async () => {
        const h = await fixture({ A: [line('First'), { data: Array.from({ length: 65_000 }, () => 0), type: 'plugin.payload' }] });
        const first = h.flow.captureSaveContinuation(), oversized = structuredClone(first);
        oversized.injectedCommands = [{ data: Array.from({ length: 140_000 }, () => 0), type: 'plugin.payload' }];
        oversized.provenance!.injected = [unknownProvenance('test')];
        const catalog = jointRestoreParticipants(h.scenes, h.flow).scene.catalog()!;
        const normal = [{ continuation: first, scene: 'A' }, { continuation: first, scene: 'A' }];
        const [left, right] = stageOwnedContinuationBatch(pooled(normal))(catalog, true).map(token => ownedContinuationRecord(token));
        expect(right.origins).toBe(left.origins);
        const batch = stageOwnedContinuationBatch(pooled([...normal, { continuation: oversized, scene: 'A' }]));
        expect(() => batch(catalog, false)).toThrow('Owned continuation primary JSON is invalid.');
    });

    it('uses the full frame path when serialization hooks change during admission', async () => {
        const h = await fixture(), continuation = h.flow.captureSaveContinuation();
        const admit = stageOwnedContinuationBatch(pooled([{ continuation, scene: 'A' }, { continuation, scene: 'A' }]));
        const catalog = jointRestoreParticipants(h.scenes, h.flow).scene.catalog()!;
        const read = catalog.read.bind(catalog);
        const hook = vi.fn(Reflect.get(Object.prototype, 'valueOf'));
        vi.spyOn(catalog, 'read').mockImplementation(unit => {
            if (!Object.hasOwn(Object.prototype, 'toJSON')) Object.defineProperty(Object.prototype, 'toJSON', { configurable: true, value: hook });
            return read(unit);
        });
        let tokens: ReturnType<typeof admit>;
        try { tokens = admit(catalog, true); } finally { Reflect.deleteProperty(Object.prototype, 'toJSON'); }
        const [first, second] = tokens.map(token => ownedContinuationRecord(token));
        expect(hook).toHaveBeenCalled();
        expect(second.layout).toBe(first.layout);
        expect(second.origins).not.toBe(first.origins);
        expect(second.origins).toEqual(first.origins);
    });

    it('validates one root freshly while preserving sixteen replay occurrences', async () => {
        const h = await fixture({ A: Array.from({ length: 250 }, (_, index) => line('Line ' + index)) }), points = [];
        for (let index = 0; index < 16; index++) {
            if (index) await h.flow.playNext();
            points.push({ continuation: h.flow.captureSaveContinuation(), scene: 'A' });
        }
        const input = pooled(points), original = SchemaRegistry.get('dialogue')!;
        let visits = 0;
        SchemaRegistry.register('dialogue', original.refine(value => { if ((value as { text?: unknown }).text === 'Line 249') visits++; return true; }));
        try {
            const admitted = batch(h, input).map(admission => ownedContinuationRecord(admission));
            expect(visits).toBe(2); expect(admitted).toHaveLength(16);
            expect(admitted.every(record => record.layout === admitted[0].layout && record.layoutEntries === admitted[0].layoutEntries && record.layoutResource === admitted[0].layoutResource)).toBe(true);
            expect(admitted.map(record => record.replay!.command.text)).toEqual(points.map(point => point.continuation.replay!.command.text));
            expect(admitted.map(record => record.occurrence)).toEqual(points.map(point => point.continuation.provenance!.occurrence));
        } finally { SchemaRegistry.register('dialogue', original); }
    });

    it('does not reuse success for a merely shallow-frozen caller layout', async () => {
        const h = await fixture();
        const original = SchemaRegistry.get('dialogue')!;
        const wire = h.flow.captureSaveContinuation();
        const source = Object.freeze({}); Object.freeze(wire.runtimeScript);
        let visits = 0;
        SchemaRegistry.register('dialogue', original.refine(value => { if ((value as { text?: unknown }).text === 'Second') visits++; return true; }));
        try {
            const catalog = jointRestoreParticipants(h.scenes, h.flow).scene.catalog()!;
            expect(admitOwnedContinuationBatch(catalog, [{ continuation: wire, scene: 'A', source }, { continuation: wire, scene: 'A', source }])).toHaveLength(2);
            expect(visits).toBe(4);
        } finally { SchemaRegistry.register('dialogue', original); }
    });

    it('captures source keys before callbacks can mutate a caller envelope', async () => {
        const h = await fixture(), first = h.flow.captureSaveContinuation();
        freezeOwned(first.runtimeScript);
        const original = SchemaRegistry.get('dialogue')!, second = { ...first, sourceFingerprint: 'stale' }, source = Object.freeze({});
        SchemaRegistry.register('dialogue', original.refine(() => { first.sourceFingerprint = 'stale'; return true; }));
        try {
            const catalog = jointRestoreParticipants(h.scenes, h.flow).scene.catalog()!;
            expect(() => admitOwnedContinuationBatch(catalog, [{ continuation: first, scene: 'A', source }, { continuation: second, scene: 'A', source }])).toThrow();
        } finally { SchemaRegistry.register('dialogue', original); }
    });

    it('snapshots a mutable frame cursor before fresh dynamic callbacks', async () => {
        const h = await fixture(), first = h.flow.captureSaveContinuation();
        freezeOwned(first.runtimeScript);
        const original = SchemaRegistry.get('set')!, second = structuredClone(first), source = Object.freeze({});
        second.runtimeScript = first.runtimeScript; second.injectedCommands = [{ key: 'probe', type: 'set', value: 1 }]; second.provenance!.injected = [unknownProvenance('test')];
        const cursor = second.nextIndex;
        SchemaRegistry.register('set', original.refine(() => { second.nextIndex = Number.MAX_SAFE_INTEGER; return true; }));
        try {
            const catalog = jointRestoreParticipants(h.scenes, h.flow).scene.catalog()!;
            const records = admitOwnedContinuationBatch(catalog, [{ continuation: first, scene: 'A', source }, { continuation: second, scene: 'A', source }]).map(admission => ownedContinuationRecord(admission));
            expect(second.nextIndex).toBe(Number.MAX_SAFE_INTEGER); expect(records[1].cursor).toBe(cursor);
        } finally { SchemaRegistry.register('set', original); }
    });

    it('never treats a layout frozen by a callback as prevalidated immutable data', async () => {
        const h = await fixture(), first = h.flow.captureSaveContinuation();
        const command = { type: 'plugin.payload', value: 'original' };
        first.runtimeScript.push({ command, kind: 'injected' }); first.provenance!.runtime.push(unknownProvenance('test'));
        const original = SchemaRegistry.get('dialogue')!, second = { ...first }, source = Object.freeze({}); let armed = true;
        SchemaRegistry.register('dialogue', original.refine(() => { if (armed) { armed = false; command.value = 'modified'; freezeOwned(first.runtimeScript); } return true; }));
        try {
            const catalog = jointRestoreParticipants(h.scenes, h.flow).scene.catalog()!;
            const records = admitOwnedContinuationBatch(catalog, [{ continuation: first, scene: 'A', source }, { continuation: second, scene: 'A', source }]).map(admission => ownedContinuationRecord(admission));
            expect(records[0].layout.at(-1)!.command.value).toBe('original'); expect(records[1].layout.at(-1)!.command.value).toBe('modified');
        } finally { SchemaRegistry.register('dialogue', original); }
    });

    it.each(['accessor', 'cycle'])('refuses a frozen %s without invoking getters', async kind => {
        const h = await fixture(), first = h.flow.captureSaveContinuation(); freezeOwned(first.runtimeScript);
        const getter = vi.fn(() => []), second = { ...first }, source = Object.freeze({});
        if (kind === 'accessor') Object.defineProperty(second, 'injectedCommands', { enumerable: true, get: getter });
        else Reflect.set(second, 'cycle', second);
        Object.freeze(second);
        const catalog = jointRestoreParticipants(h.scenes, h.flow).scene.catalog()!;
        expect(() => admitOwnedContinuationBatch(catalog, [{ continuation: first, scene: 'A', source }, { continuation: second, scene: 'A', source }])).toThrow();
        expect(getter).not.toHaveBeenCalled();
    });

    it('does not retain schema success between batches', async () => {
        const h = await fixture(), wire = h.flow.captureSaveContinuation(), input = pooled([{ continuation: wire, scene: 'A' }, { continuation: wire, scene: 'A' }]);
        const original = SchemaRegistry.get('dialogue')!; let valid = true;
        SchemaRegistry.register('dialogue', original.refine(() => valid));
        try { expect(batch(h, input)).toHaveLength(2); valid = false; expect(() => batch(h, input)).toThrow(); }
        finally { SchemaRegistry.register('dialogue', original); }
    });

    it.each(['source', 'revision'])('retires the batch on a later dynamic %s callback', async kind => {
        const h = await fixture(), first = h.flow.captureSaveContinuation(); await h.flow.playNext(); const second = h.flow.captureSaveContinuation();
        second.injectedCommands = [{ key: 'probe', type: 'set', value: 1 }]; second.provenance!.injected = [unknownProvenance('test')];
        const input = pooled([{ continuation: first, scene: 'A' }, { continuation: second, scene: 'A' }]), original = SchemaRegistry.get('set')!;
        let armed = true;
        SchemaRegistry.register('set', original.refine(() => {
            if (armed) { armed = false; if (kind === 'source') h.scenes.addScene('A', [line('Replacement')]); else SchemaRegistry.register('set', original); }
            return true;
        }));
        try { expect(() => batch(h, input)).toThrow(); expect(h.flow.currentPresentationContext?.provenance.origin.kind).toBe('authored'); }
        finally { SchemaRegistry.register('set', original); }
    });

    it('never retries a rejected dynamic schema to turn failure into success', async () => {
        const h = await fixture(), first = h.flow.captureSaveContinuation();
        const original = SchemaRegistry.get('set')!;
        const second = structuredClone(first);
        second.injectedCommands = [{ key: 'probe', type: 'set', value: 1 }]; second.provenance!.injected = [unknownProvenance('test')];
        let calls = 0;
        SchemaRegistry.register('set', original.refine(() => ++calls > 1));
        try { expect(() => batch(h, pooled([{ continuation: first, scene: 'A' }, { continuation: second, scene: 'A' }]))).toThrow(); expect(calls).toBe(1); }
        finally { SchemaRegistry.register('set', original); }
    });

    it('charges the shared root with every queue eager-work budget', async () => {
        const h = await fixture(), first = h.flow.captureSaveContinuation(), second = structuredClone(first);
        second.injectedCommands = [{ body: Array.from({ length: 25 }, () => ({ key: 'i', type: 'set', value: 1 })), from: 0, step: 1, to: 10_000, type: 'for' }];
        second.provenance!.injected = [unknownProvenance('test')];
        expect(() => batch(h, pooled([{ continuation: first, scene: 'A' }, { continuation: second, scene: 'A' }]))).toThrow();
    });

    it('preserves opaque plugin data and optional unknown-provenance fallback', async () => {
        const h = await fixture(), first = h.flow.captureSaveContinuation(), second = structuredClone(first);
        second.injectedCommands = [JSON.parse('{"type":"plugin.payload","commands":[null],"opaque":{"type":"for","step":0}}') as BaseCommand];
        second.provenance!.injected = [unknownProvenance('test')]; second.provenance!.units[0].identity = 'changed ancestry';
        const admitted = batch(h, pooled([{ continuation: first, scene: 'A' }, { continuation: second, scene: 'A' }])).map(admission => ownedContinuationRecord(admission));
        expect(admitted[1].queue.entries()[0].command).toEqual(second.injectedCommands[0]); expect(admitted[1].replayOrigin?.origin.kind).toBe('unknown');
    });

    it('stages no executable callbacks and validates freshly before primary adoption', async () => {
        const h = await fixture();
        const original = SchemaRegistry.get('dialogue')!;
        const wire = h.flow.captureSaveContinuation();
        let calls = 0, valid = true;
        SchemaRegistry.register('dialogue', original.refine(() => { calls++; return valid; }));
        try {
            const plan = await prepareJointModelRestore(h.scenes, h.flow, 'A', wire.nextIndex, wire);
            const before = calls;
            attachJointHistoricalCheckpointSources(plan, stageHistoricalCheckpointSources(h.scenes, h.flow, pooled([{ continuation: wire, scene: 'A' }])));
            expect(calls).toBe(before); valid = false;
            expect(() => commitJointModelRestore(h.scenes, h.flow, plan)).toThrow(); expect(h.scenes.currentSceneName).toBe('A');
        } finally { SchemaRegistry.register('dialogue', original); }
    });
});
