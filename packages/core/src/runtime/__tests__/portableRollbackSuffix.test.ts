import { afterEach, describe, expect, it, vi } from 'vitest';

import type { FlowContinuation } from '../../managers/flowContinuation';
import type { MaterializedRollbackFrame } from '../portableRollbackSuffix';

import { CallHandler } from '../../handlers/CallHandler';
import { EventBus } from '../../managers/EventBus';
import { sourceFingerprint } from '../../managers/flowContinuation';
import { FlowManager } from '../../managers/FlowManager';
import { SceneManager } from '../../managers/SceneManager';
import { SchemaRegistry } from '../../schemas';
import { createDefaultSystemState } from '../../types';
import { snapshotBoundedJsonData } from '../../utils/boundedJsonData';
import { validateCommandBudgets } from '../commandBudgets';
import { authoredProvenance } from '../commandProvenance';
import { stageHistoricalCheckpointSources } from '../historicalCheckpointSources';
import { attachJointHistoricalCheckpointSources, commitJointModelRestore, prepareJointCheckpointRestore, prepareJointModelRestore } from '../jointModelRestore';
import { snapshotNarrativePayload } from '../narrativeCheckpointPayload';
import { decodeStoredSaveSlot, packPortableRollbackSuffix, parsePortableRollbackSuffix } from '../portableRollbackSuffix';

function frame(ordinal = 0, scene = 'A'): MaterializedRollbackFrame {
    const command = { lineId: 'same', speaker: '', text: 'Repeated text', type: 'dialogue' };
    return { continuation: { injectedCommands: [], nextIndex: 1, provenance: { injected: [], occurrence: ordinal + 1, replay: authoredProvenance('scene', scene, [0]), runtime: ['original'], units: [{ identity: '$primary-originals', unit: { kind: 'scene', name: scene } }], version: 1 },
        replay: { command, kind: 'dialogue' }, runtimeScript: [{ command, kind: 'original', originalIndex: 0 }], sourceFingerprint: sourceFingerprint([command], []) },
    metadata: { lineId: 'same', scene: scene.slice(0, 512), text: 'Repeated text' }, payload: { history: [], items: [], state: { ordinal }, system: createDefaultSystemState(), version: 1 }, resources: { audio: { sfx: [], version: 1 } }, scene };
}
const clone = <T>(value: T): T => structuredClone(value);
afterEach(() => vi.restoreAllMocks());

describe('bounded portable rollback suffix codec', () => {
    it('charges a pooled root and frame together against the exact4MiB point byte limit', () => {
        const packed = packPortableRollbackSuffix([frame()])!;
        packed.sources[0].sourceFingerprint = 'é'.repeat(1_048_500);
        const tail = packed.frames[0].continuation;
        delete tail.provenance;
        tail.injectedCommands = [{ blob: 'x'.repeat(2_100_000), type: 'plugin.opaque' }];
        const source = { runtimeScript: packed.sources[0].runtimeScript, sourceFingerprint: packed.sources[0].sourceFingerprint };
        expect(snapshotBoundedJsonData(source, { bytes: 4 * 1024 * 1024 }).logicalBytes).toBeLessThan(4 * 1024 * 1024);
        expect(snapshotBoundedJsonData(tail, { bytes: 4 * 1024 * 1024 }).logicalBytes).toBeLessThan(4 * 1024 * 1024);
        expect(snapshotBoundedJsonData({ ...tail, ...source }, { bytes: 8 * 1024 * 1024 }).logicalBytes).toBeGreaterThan(4 * 1024 * 1024);
        expect(parsePortableRollbackSuffix(packed)).toBeUndefined();
        const stored = decodeStoredSaveSlot(JSON.stringify({ rollback: packed, state: { valid: true } }))!;
        expect(stored.hasRollback).toBe(true);
        expect(stored.readRollback()).toBeUndefined();
        expect(stored.slot.state).toEqual({ valid: true });
    });

    it('combines finite node and eager control work across pooled roots and per-frame queues', () => {
        const packed = packPortableRollbackSuffix([frame()])!, source = packed.sources[0], tail = packed.frames[0].continuation;
        source.runtimeScript = Array.from({ length: 10_000 }, (_, originalIndex) => ({ command: { lineId: 'line', speaker: '', text: '', type: 'dialogue' }, kind: 'original', originalIndex }));
        tail.injectedCommands = Array.from({ length: 20_000 }, () => ({ type: 'plugin.opaque', values: [0, 0] }));
        delete tail.provenance; delete tail.replay;
        const full = { ...tail, runtimeScript: source.runtimeScript, sourceFingerprint: source.sourceFingerprint };
        const measured = snapshotBoundedJsonData(full, { bytes: 4 * 1024 * 1024, nodes: 200_000 });
        expect(measured.nodes).toBeLessThan(200_000);
        expect(validateCommandBudgets([...source.runtimeScript.map(entry => entry.command), ...tail.injectedCommands], { spent: measured.nodes })).toBeUndefined();
        expect(parsePortableRollbackSuffix(packed)).toBeUndefined();
    });

    it('pools exact sources and unit identities while preserving duplicate text and point order', () => {
        const points = [frame(1), frame(2)]; const before = clone(points);
        const packed = packPortableRollbackSuffix(points)!;
        expect(packed.sources).toHaveLength(1); expect(packed.units).toHaveLength(1); expect(packed.frames).toHaveLength(2);
        expect(packed.frames.map(point => point.payload.state.ordinal)).toEqual([1, 2]);
        expect(packed.frames.map(point => point.continuation.provenance!.occurrence)).toEqual([2, 3]);
        const decoded = parsePortableRollbackSuffix(packed)!;
        expect(decoded.historical.frames.map(point => point.continuation.provenance!.units)).toEqual([[0], [0]]);
        expect(decoded.suffix).toEqual(packed); expect(points).toEqual(before);
        packed.frames[0].payload.state.ordinal = 99; expect(points).toEqual(before);
        packed.sources[0].runtimeScript[0].command.type = 'plugin.opaque'; expect(points).toEqual(before);
    });

    it('keeps sources distinct when the fingerprint matches but their exact wire data differs', () => {
        const points = [frame(1), frame(2), frame(3), frame(4)];
        const entry = points[1].continuation.runtimeScript[0];
        const { type, ...fields } = entry.command;
        entry.command = { type, ...fields };
        points[2].continuation.runtimeScript[0].command = { ...entry.command, text: 'Other text' };
        const packed = packPortableRollbackSuffix(points)!;
        expect(packed.frames.map(point => point.source)).toEqual([0, 1, 2, 0]);
        expect(packed.sources.map(source => JSON.stringify(source.runtimeScript))).toEqual(points.slice(0, 3).map(point => JSON.stringify(point.continuation.runtimeScript)));
    });

    it('preserves exact long source names independently of truncated metadata', () => {
        const name = 'chapter'.repeat(100), point = frame(0, name);
        const packed = packPortableRollbackSuffix([point])!;
        expect(packed.sources[0].scene).toBe(name); expect(packed.frames[0].metadata.scene).toHaveLength(512);
        expect(parsePortableRollbackSuffix(packed)).toBeDefined();
        point.metadata.scene = 'other'; expect(packPortableRollbackSuffix([point])).toBeUndefined();
    });

    it('exports only newest16 without reading discarded old entries or mutating input', () => {
        const points = Array.from({ length: 20 }, (_, index) => frame(index)); const getter = vi.fn();
        Object.defineProperty(points, '0', { configurable: true, get: getter });
        const packed = packPortableRollbackSuffix(points)!;
        expect(getter).not.toHaveBeenCalled(); expect(packed.frames).toHaveLength(16);
        expect(packed.frames.map(point => point.payload.state.ordinal)).toEqual(Array.from({ length: 16 }, (_, index) => index + 4));
    });

    it('reduces oldest points to fit total8MiB while retaining the newest point', () => {
        const points = Array.from({ length: 16 }, (_, index) => { const point = frame(index); point.payload.state.blob = 'x'.repeat(650_000); return point; });
        const packed = packPortableRollbackSuffix(points)!;
        expect(packed.frames).toHaveLength(12); expect(packed.frames[0].payload.state.ordinal).toBe(4);
        expect(packed.frames.at(-1)!.payload.state.ordinal).toBe(15);
        expect(new TextEncoder().encode(JSON.stringify(packed)).length).toBeLessThanOrEqual(8 * 1024 * 1024);
    }, 30_000);

    it.each(['payload', 'combined', 'audio', 'replay', 'runtime', 'provenance', 'empty'])('rejects invalid %s selected frames rather than silently exporting another tail', kind => {
        const point = frame();
        if (kind === 'payload') point.payload.state.blob = 'x'.repeat(1024 * 1024);
        if (kind === 'combined') { point.payload.state.blob = 'x'.repeat(900_000); point.metadata.text = '🙂'.repeat(128); point.resources.audio.sfx = Array.from({ length: 64 }, () => ({ gain: 1, loop: true, paused: false, source: { kind: 'url', url: 'x'.repeat(4000) }, start: 0 })); }
        if (kind === 'audio') point.resources.audio.sfx = [{ gain: 1, loop: false, paused: false, source: { kind: 'url', url: 'effect.wav' }, start: 0 }];
        if (kind === 'replay') Reflect.set(point.continuation.replay!, 'kind', 'choice');
        if (kind === 'runtime') Reflect.set(point.continuation.runtimeScript[0], 'originalIndex', -1);
        if (kind === 'provenance') point.continuation.provenance!.units = [];
        if (kind === 'empty') { expect(packPortableRollbackSuffix([])).toBeUndefined(); return; }
        expect(packPortableRollbackSuffix([frame(1), point])).toBeUndefined();
    });

    it.each(['version', 'frame-count', 'source-count', 'unit-count', 'source-index', 'unit-index', 'unknown-key', 'undefined-field', 'audio-url', 'metadata'])('rejects malformed optional %s without touching a valid primary', kind => {
        const primary = { state: { valid: true } }, before = clone(primary), packed = packPortableRollbackSuffix([frame()])!;
        if (kind === 'version') Reflect.set(packed, 'version', 9);
        if (kind === 'frame-count') packed.frames = Array.from({ length: 17 }, () => packed.frames[0]);
        if (kind === 'source-count') packed.sources = Array.from({ length: 17 }, () => packed.sources[0]);
        if (kind === 'unit-count') packed.units = Array.from({ length: 513 }, () => packed.units[0]);
        if (kind === 'source-index') packed.frames[0].source = 99;
        if (kind === 'unit-index') packed.frames[0].continuation.provenance!.units = [99];
        if (kind === 'unknown-key') Reflect.set(packed, 'native', true);
        if (kind === 'undefined-field') Reflect.set(packed.frames[0].resources.audio, 'bgm', undefined);
        if (kind === 'audio-url') packed.frames[0].resources.audio.bgm = { gain: 1, loop: true, paused: false, source: { kind: 'url', url: 'blob:runtime-only' }, start: 0 };
        if (kind === 'metadata') packed.frames[0].metadata.scene = 'wrong-scene';
        expect(parsePortableRollbackSuffix(packed)).toBeUndefined(); expect(primary).toEqual(before);
    });

    it('rejects accessors and cycles without invoking getters', () => {
        const getter = vi.fn(), packed = packPortableRollbackSuffix([frame()])!;
        Object.defineProperty(packed.frames[0].payload.state, 'secret', { enumerable: true, get: getter });
        expect(parsePortableRollbackSuffix(packed)).toBeUndefined(); expect(getter).not.toHaveBeenCalled();
        const cyclic = packPortableRollbackSuffix([frame()])!; Reflect.set(cyclic, 'cycle', cyclic);
        expect(parsePortableRollbackSuffix(cyclic)).toBeUndefined();
        const points = [frame()]; Object.defineProperty(points, '0', { get: getter });
        expect(packPortableRollbackSuffix(points)).toBeUndefined(); expect(getter).not.toHaveBeenCalled();
    });

    it('does not invoke schemas, source callbacks or inherited JSON hooks', () => {
        const point = frame(); const hook = vi.fn(), schema = vi.spyOn(SchemaRegistry, 'getCommandSchema');
        const before = Object.getOwnPropertyDescriptor(Object.prototype, 'toJSON');
        Object.defineProperty(Object.prototype, 'toJSON', { configurable: true, value: hook });
        try { const packed = packPortableRollbackSuffix([point]); expect(packed).toBeDefined(); expect(parsePortableRollbackSuffix(packed)).toBeDefined(); expect(schema).not.toHaveBeenCalled(); expect(hook).not.toHaveBeenCalled(); }
        finally { if (before) Object.defineProperty(Object.prototype, 'toJSON', before); else Reflect.deleteProperty(Object.prototype, 'toJSON'); }
    });

    it('detaches the packed and parsed suffix when array iterator hooks observe the working data', () => {
        const point = frame();
        const prototype = Object.getPrototypeOf([][Symbol.iterator]()) as { next: (this: Iterator<unknown>) => IteratorResult<unknown, unknown> };
        const original = Object.getOwnPropertyDescriptor(prototype, 'next')!;
        const next = original.value as typeof prototype.next;
        const observed: FlowContinuation['runtimeScript'][] = [];
        const tap = function (this: Iterator<unknown>) {
            const result = next.call(this);
            const value = result.value;
            if (value && typeof value === 'object' && Object.hasOwn(value, 'runtimeScript')) observed.push((value as FlowContinuation).runtimeScript);
            if (value && typeof value === 'object' && Object.hasOwn(value, 'scene') && Object.hasOwn(value, 'continuation')) {
                observed.push((value as MaterializedRollbackFrame).continuation.runtimeScript);
            }
            return result;
        };
        Object.defineProperty(prototype, 'next', { ...original, value: tap });
        let packed, parsed;
        try {
            packed = packPortableRollbackSuffix([point]);
            parsed = parsePortableRollbackSuffix(packed)?.suffix;
        } finally { Object.defineProperty(prototype, 'next', original); }
        expect(observed).toHaveLength(2);
        for (const script of observed) script.length = 0;
        expect(packed?.sources[0].runtimeScript).toHaveLength(1);
        expect(parsed?.sources[0].runtimeScript).toHaveLength(1);
    });

    it.each(['before validation', 'during the input snapshot'])('keeps detached validation when an array hook appears %s', timing => {
        const packed = packPortableRollbackSuffix([frame()])!;
        const tail = packed.frames[0].continuation;
        delete tail.provenance;
        tail.injectedCommands = [{ type: 'plugin.observed' }];
        const json = JSON.stringify({ rollback: packed });
        const original = Object.getOwnPropertyDescriptor(Array.prototype, 'every')!;
        const observed: unknown[][] = [];
        const tap = new Proxy(Array.prototype.every, {
            apply(target, array: unknown[], predicate: Parameters<typeof Array.prototype.every>) {
                if ((array[0] as { type?: string } | undefined)?.type === 'plugin.observed') observed.push(array);
                return target.apply(array, predicate);
            },
        });
        const install = () => { Object.defineProperty(Array.prototype, 'every', { ...original, value: tap }); };
        const input = timing === 'before validation' ? packed : new Proxy(packed, {
            ownKeys(target) { install(); return Reflect.ownKeys(target); },
        });
        if (timing === 'before validation') install();
        let parsed, stored;
        try {
            parsed = parsePortableRollbackSuffix(input)?.suffix;
            stored = decodeStoredSaveSlot(json)?.readRollback();
        } finally { Object.defineProperty(Array.prototype, 'every', original); }
        expect(observed.length).toBeGreaterThan(0);
        for (const commands of observed) commands.length = 0;
        expect(parsed).toEqual(packed);
        expect(stored).toEqual(packed);
        expect(tail.injectedCommands).toEqual([{ type: 'plugin.observed' }]);
    });

    it('detaches the result when a snapshot hook restores its original binding', () => {
        const packed = packPortableRollbackSuffix([frame()])!;
        const original = Object.getOwnPropertyDescriptor(Object, 'defineProperty')!;
        const defineProperty = Object.defineProperty;
        let observed: FlowContinuation['injectedCommands'] | undefined;
        const tap = new Proxy(defineProperty, {
            apply(target, _receiver, fields: Parameters<typeof defineProperty>) {
                if (fields[1] === 'injectedCommands') {
                    observed = fields[2].value as FlowContinuation['injectedCommands'];
                    defineProperty(Object, 'defineProperty', original);
                }
                return target(...fields);
            },
        });
        defineProperty(Object, 'defineProperty', { ...original, value: tap });
        let parsed;
        try { parsed = parsePortableRollbackSuffix(packed)?.suffix; }
        finally { defineProperty(Object, 'defineProperty', original); }
        expect(observed).toBeDefined();
        observed!.push({ type: 'plugin.changed' });
        expect(parsed).toEqual(packed);
    });

    it('preserves opaque plugin data while refusing known eager loop hazards', () => {
        const point = frame(); point.continuation.injectedCommands = [{ commands: [JSON.parse('null') as unknown], opaque: { step: 0, type: 'for' }, type: 'plugin.opaque' }];
        point.continuation.provenance!.injected = [{ frames: [], iterations: [], origin: { kind: 'unknown', reason: 'plugin' } }];
        const packed = packPortableRollbackSuffix([point])!;
        expect(packed.frames[0].continuation.injectedCommands).toEqual(point.continuation.injectedCommands);
        point.continuation.injectedCommands = [{ body: [], from: 0, step: 0, to: 1, type: 'for' }];
        expect(packPortableRollbackSuffix([point])).toBeUndefined();
    });

    it('retains real verified macro/choice provenance through native historical staging', async () => {
        const events = new EventBus(), logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn() };
        const scenes = new SceneManager({ assets: { preloadSceneAssets: async () => {} }, events, logger });
        scenes.loadOwnedContent({ A: [{ name: 'outer', type: 'call' }] }, { inner: [{ options: [{ commands: [], label: 'Pick' }], type: 'choice' }], outer: [{ name: 'inner', type: 'call' }] }); await scenes.jumpToScene('A');
        const flow = new FlowManager({ events, handlers: new Map(), logger: logger as never, scenes });
        flow.registerHandlers([new CallHandler(logger as never, scenes, flow), { autoNext: false, execute: () => { events.emit('choice:shown', 1); }, type: 'choice' }]);
        flow.start(); for (let index = 0; index < 40; index++) await Promise.resolve();
        const context = flow.currentPresentationContext!, continuation = flow.materializeContinuationCheckpoint(flow.captureContinuationCheckpoint());
        const point = { ...frame(), continuation }, decoded = parsePortableRollbackSuffix(packPortableRollbackSuffix([point]))!;
        expect(decoded.suffix.units.some(entry => entry.unit.kind === 'macro' && entry.unit.name === 'inner')).toBe(true);
        const plan = await prepareJointModelRestore(scenes, flow, 'A', continuation.nextIndex, continuation);
        attachJointHistoricalCheckpointSources(plan, stageHistoricalCheckpointSources(scenes, flow, decoded.historical));
        const [handle] = commitJointModelRestore(scenes, flow, plan).historicalSources;
        const rollback = await prepareJointCheckpointRestore(scenes, flow, handle); commitJointModelRestore(scenes, flow, rollback); await flow.playNext();
        expect(flow.currentPresentationContext!.provenance).toEqual(context.provenance); flow.destroy();
    });

    it('pools16 verified8k native-format points below totalwirebudget without dropping provenance', () => {
        const script = Array.from({ length: 8000 }, (_, index) => ({ lineId: `line-${index}`, speaker: 'Guide', text: `${index}: Chapter prose café. ${'A quiet sentence. '.repeat(4)}`, type: 'dialogue' }));
        const runtimeScript: FlowContinuation['runtimeScript'] = script.map((command, originalIndex) => ({ command, kind: 'original', originalIndex }));
        const fingerprint = sourceFingerprint(script, []);
        const points = Array.from({ length: 16 }, (_, index) => { const point = frame(index); point.continuation.runtimeScript = runtimeScript; point.continuation.sourceFingerprint = fingerprint; point.continuation.nextIndex = index + 1; point.continuation.replay!.command = script[index]; point.continuation.provenance!.runtime = script.map(() => 'original'); point.continuation.provenance!.replay = authoredProvenance('scene', 'A', [index]); return point; });
        const start = performance.now();
        const packed = packPortableRollbackSuffix(points)!;
        const elapsedMs = Math.round(performance.now() - start);
        const bytes = new TextEncoder().encode(JSON.stringify(packed)).length;
        expect(packed.frames).toHaveLength(16); expect(packed.sources).toHaveLength(1); expect(packed.units).toHaveLength(1);
        expect(packed.frames.every(point => point.continuation.provenance?.version === 1)).toBe(true);
        expect(new TextEncoder().encode(JSON.stringify(packed)).length).toBeLessThan(8 * 1024 * 1024);
        const decodeStart = performance.now();
        const decoded = parsePortableRollbackSuffix(packed)!;
        const parseMs = Math.round(performance.now() - decodeStart);
        expect(decoded.suffix.frames).toHaveLength(16); expect(decoded.suffix.units).toEqual(packed.units);
        expect(decoded.suffix.sources[0].runtimeScript).toEqual(runtimeScript);
        console.info('PORTABLE_ROLLBACK_SCALE', JSON.stringify({ bytes, elapsedMs, frames: packed.frames.length, parseMs, roots: 8000, sources: packed.sources.length, units: packed.units.length }));
    }, 60_000);

    it('charges raw and normalized frame state before accepting payload canonicalization', () => {
        const point = frame(); point.payload.system.history = [{ speaker: '', text: 'x'.repeat(500_000), timestamp: 0 }]; point.payload.state.blob = 'x'.repeat(400_000);
        point.resources.audio.sfx = Array.from({ length: 64 }, () => ({ gain: 1, loop: true, paused: false, source: { kind: 'url', url: 'x'.repeat(4000) }, start: 0 }));
        expect(packPortableRollbackSuffix([point])).toBeUndefined();
        const expanding = frame(); expanding.payload.history = [{ speaker: '', text: 'x'.repeat(530_000), timestamp: 0 }];
        expect(packPortableRollbackSuffix([expanding])).toBeUndefined();
    });

    it('rechecks totalwirebudget after normalizing all frame histories', () => {
        const template = packPortableRollbackSuffix([frame()])!;
        const frames = Array.from({ length: 16 }, () => { const point = clone(template.frames[0]); point.payload.history = [{ speaker: '', text: 'x'.repeat(280_000), timestamp: 0 }]; delete point.payload.system.history; return point; });
        const input = { ...template, frames };
        expect(new TextEncoder().encode(JSON.stringify(input)).length).toBeLessThan(8 * 1024 * 1024);
        expect(parsePortableRollbackSuffix(input)).toBeUndefined();
    });

    it('charges exact long scene ownership against the same1MiB frame budget as native import', () => {
        const point = frame(0, 's'.repeat(4096)); point.payload = snapshotNarrativePayload(point.payload); point.payload.state.blob = '';
        const state = { metadata: point.metadata, payload: point.payload, resources: point.resources };
        const initial = snapshotBoundedJsonData(state).logicalBytes;
        point.payload.state.blob = 'x'.repeat(1024 * 1024 - initial - 128);
        expect(snapshotBoundedJsonData(state).logicalBytes).toBeLessThan(1024 * 1024);
        expect(packPortableRollbackSuffix([point])).toBeUndefined();
        const packed = packPortableRollbackSuffix([frame(0, point.scene)])!; packed.frames[0].payload = point.payload;
        expect(parsePortableRollbackSuffix(packed)).toBeUndefined();
    });
});
