import { afterEach, describe, expect, it, vi } from 'vitest';

import type { FlowContinuation } from '../../managers/flowContinuation';
import type { Script } from '../../types';
import type { HistoricalCheckpointSourcesInput } from '../historicalCheckpointSources';

import { CallHandler } from '../../handlers/CallHandler';
import { EventBus } from '../../managers/EventBus';
import { FlowManager } from '../../managers/FlowManager';
import { SceneManager } from '../../managers/SceneManager';
import { SchemaRegistry } from '../../schemas';
import { injectChildren } from '../commandProvenance';
import { stageHistoricalCheckpointSources } from '../historicalCheckpointSources';
import { attachJointHistoricalCheckpointSources, commitJointModelRestore, prepareJointCheckpointRestore, prepareJointModelRestore } from '../jointModelRestore';
import { jointRestoreParticipants } from '../jointRestoreRegistry';
import { OwnedContinuationCheckpoints } from '../ownedCheckpointPool';
import { OwnedFlowState } from '../ownedFlowState';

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
async function primary(h: Awaited<ReturnType<typeof fixture>>, input: unknown) {
    const wire = h.flow.captureSaveContinuation();
    const plan = await prepareJointModelRestore(h.scenes, h.flow, 'A', wire.nextIndex, wire);
    attachJointHistoricalCheckpointSources(plan, stageHistoricalCheckpointSources(h.scenes, h.flow, input));
    return { plan, wire };
}
afterEach(() => vi.restoreAllMocks());

describe('historical native checkpoint sources', () => {
    it('publishes branded historical handles with an ordinary primary before any replay registration', async () => {
        const h = await fixture();
        const old = h.flow.captureSaveContinuation(); await h.flow.playNext();
        const { plan } = await primary(h, pooled([{ continuation: old, scene: 'A' }]));
        const receipt = commitJointModelRestore(h.scenes, h.flow, plan);
        expect(Object.isFrozen(receipt.historicalSources)).toBe(true); expect(receipt.historicalSources).toHaveLength(1);
        const handle = receipt.historicalSources[0]; expect(h.flow.isContinuationCheckpointCurrent(handle)).toBe(true);
        const rollback = await prepareJointCheckpointRestore(h.scenes, h.flow, handle);
        commitJointModelRestore(h.scenes, h.flow, rollback); await h.flow.playNext();
        expect((h.execute.mock.calls.at(-1)?.[0] as { text: string }).text).toBe('First');
    });

    it.each(['shape', 'oversized', 'source', 'getter', 'unit-index', 'bad-frame'])('discards an invalid %s suffix while adopting the valid primary', async reason => {
        const h = await fixture(); const wire = h.flow.captureSaveContinuation(); const input = pooled([{ continuation: wire, scene: 'A' }]);
        let value: unknown = input; const getter = vi.fn();
        if (reason === 'shape') value = { ...input, frames: Array.from({ length: 17 }, () => input.frames[0]) };
        if (reason === 'oversized') value = { ...input, sources: [{ ...input.sources[0], sourceFingerprint: 'x'.repeat(8 * 1024 * 1024) }] };
        if (reason === 'source') input.sources[0].sourceFingerprint = 'changed';
        if (reason === 'getter') value = Object.defineProperty({}, 'frames', { get: getter });
        if (reason === 'bad-frame') input.frames.push({ ...input.frames[0], continuation: { ...input.frames[0].continuation, nextIndex: -1 } });
        if (reason === 'unit-index') input.frames[0].continuation.provenance!.units = [999];
        const { plan } = await primary(h, value); const receipt = commitJointModelRestore(h.scenes, h.flow, plan);
        expect(getter).not.toHaveBeenCalled(); expect(receipt.historicalSources).toEqual([]); expect(h.scenes.currentSceneName).toBe('A');
        await h.flow.playNext(); expect(h.flow.currentPresentationContext).toBeDefined();
    });

    it.each(['false', 'throw'])('freshly refuses a suffix-only %s refinement without rejecting the primary', async failure => {
        const h = await fixture({ A: [line('First')], B: [line('Historical')] });
        await h.scenes.jumpToScene('B'); await h.flow.playNext(); const old = h.flow.captureSaveContinuation();
        await h.scenes.jumpToScene('A'); await h.flow.playNext();
        const original = SchemaRegistry.get('dialogue')!; let valid = true;
        SchemaRegistry.register('dialogue', original.refine(value => {
            if ((value as { text?: unknown }).text !== 'Historical' || valid) return true;
            if (failure === 'throw') throw new Error('Suffix refinement threw.');
            return false;
        }));
        try {
            const { plan } = await primary(h, pooled([{ continuation: old, scene: 'B' }])); valid = false;
            expect(commitJointModelRestore(h.scenes, h.flow, plan).historicalSources).toEqual([]);
            await h.flow.playNext(); expect((h.execute.mock.calls.at(-1)?.[0] as { text: string }).text).toBe('First');
        } finally { SchemaRegistry.register('dialogue', original); }
    });

    it('discards stale historical source content without touching the newer primary', async () => {
        const h = await fixture({ A: [line('First')], B: [line('Old')] });
        await h.scenes.jumpToScene('B'); await h.flow.playNext(); const old = h.flow.captureSaveContinuation();
        h.scenes.addScene('B', [line('New')]); await h.scenes.jumpToScene('A'); await h.flow.playNext();
        const { plan } = await primary(h, pooled([{ continuation: old, scene: 'B' }]));
        expect(commitJointModelRestore(h.scenes, h.flow, plan).historicalSources).toEqual([]);
        expect(h.scenes.readAuthoredUnit({ kind: 'scene', name: 'B' })![0].text).toBe('New');
    });

    it('discards a staged suffix after source replacement while accepting a newly prepared primary', async () => {
        const h = await fixture({ A: [line('First')], B: [line('Old')] });
        await h.scenes.jumpToScene('B'); await h.flow.playNext(); const old = h.flow.captureSaveContinuation();
        await h.scenes.jumpToScene('A'); await h.flow.playNext();
        const cap = stageHistoricalCheckpointSources(h.scenes, h.flow, pooled([{ continuation: old, scene: 'B' }]));
        h.scenes.addScene('B', [line('New')]);
        const wire = h.flow.captureSaveContinuation(); const plan = await prepareJointModelRestore(h.scenes, h.flow, 'A', wire.nextIndex, wire);
        attachJointHistoricalCheckpointSources(plan, cap);
        expect(commitJointModelRestore(h.scenes, h.flow, plan).historicalSources).toEqual([]);
    });

    it('publishes no handles or pool retirement when primary final validation fails', async () => {
        const h = await fixture(); const old = h.flow.captureContinuationCheckpoint(); const before = h.flow.continuationCheckpointStats();
        const original = SchemaRegistry.get('dialogue')!; let valid = true;
        SchemaRegistry.register('dialogue', original.refine(() => valid));
        try {
            const { plan } = await primary(h, pooled([{ continuation: h.flow.captureSaveContinuation(), scene: 'A' }]));
            valid = false;
            expect(() => commitJointModelRestore(h.scenes, h.flow, plan)).toThrow();
            expect(h.flow.isContinuationCheckpointCurrent(old)).toBe(true); expect(h.flow.continuationCheckpointStats()).toEqual(before);
        } finally { SchemaRegistry.register('dialogue', original); }
    });

    it('discards the whole suffix when distinct retained native layouts exceed the logical pool budget', async () => {
        const h = await fixture(); h.scenes.injectCommands([{ speaker: '', text: 'x'.repeat(1_060_000), type: 'dialogue' }]);
        const wire = h.flow.captureSaveContinuation();
        const points = Array.from({ length: 16 }, (_, index) => {
            const continuation: FlowContinuation = { ...wire, provenance: { ...wire.provenance!, runtime: wire.provenance!.runtime.map(origin => origin === 'original' ? origin : { ...origin, origin: { kind: 'unknown', reason: `point-${index}` } }) } };
            return { continuation, scene: 'A' };
        });
        const input = pooled(points); expect(input.sources).toHaveLength(1);
        const capture = vi.spyOn(OwnedContinuationCheckpoints.prototype, 'capture');
        const { plan } = await primary(h, input);
        expect(commitJointModelRestore(h.scenes, h.flow, plan).historicalSources).toEqual([]);
        expect(capture).toHaveBeenCalledTimes(16);
    }, 60_000);

    it('uses the captured native factory when mutable static methods are replaced', async () => {
        const h = await fixture();
        const { plan } = await primary(h, pooled([{ continuation: h.flow.captureSaveContinuation(), scene: 'A' }]));
        const override = vi.spyOn(OwnedFlowState, 'historical').mockImplementation(() => { throw new Error('Forged factory.'); });
        expect(commitJointModelRestore(h.scenes, h.flow, plan).historicalSources).toHaveLength(1);
        expect(override).not.toHaveBeenCalled();
    });

    it('rejects foreign/forged/reused caps and native-rollback attachment without partial publication', async () => {
        const foreign = await fixture(), h = await fixture(); const wire = h.flow.captureSaveContinuation();
        const handle = h.flow.captureContinuationCheckpoint();
        const cap = stageHistoricalCheckpointSources(h.scenes, h.flow, pooled([{ continuation: wire, scene: 'A' }]));
        const a = await prepareJointModelRestore(h.scenes, h.flow, 'A', wire.nextIndex, wire);
        const b = await prepareJointModelRestore(foreign.scenes, foreign.flow, 'A', wire.nextIndex, wire);
        expect(() => attachJointHistoricalCheckpointSources(b, cap)).toThrow('foreign');
        expect(() => attachJointHistoricalCheckpointSources(a, {})).toThrow('foreign');
        attachJointHistoricalCheckpointSources(a, cap);
        expect(() => attachJointHistoricalCheckpointSources(b, cap)).toThrow('foreign');
        const rollback = await prepareJointCheckpointRestore(h.scenes, h.flow, handle);
        expect(() => attachJointHistoricalCheckpointSources(rollback, cap)).toThrow('ordinary');
        expect(h.flow.continuationCheckpointStats().checkpoints).toBe(1);
        commitJointModelRestore(h.scenes, h.flow, a);
        expect(() => commitJointModelRestore(h.scenes, h.flow, a)).toThrow('already');
    });

    it('retires old pool/source caps on ordinary adoption but preserves shared rollback forks', async () => {
        const h = await fixture(); const old = h.flow.captureContinuationCheckpoint();
        const oldCap = jointRestoreParticipants(h.scenes, h.flow).flow.checkpoint(old);
        const rollback = await prepareJointCheckpointRestore(h.scenes, h.flow, old); commitJointModelRestore(h.scenes, h.flow, rollback);
        expect(oldCap.current()).toBe(true); expect(oldCap.native.current()).toBe(true);
        const wire = h.flow.captureSaveContinuation(); const plan = await prepareJointModelRestore(h.scenes, h.flow, 'A', wire.nextIndex, wire);
        const override = vi.fn(() => { throw new Error('Untrusted retire override.'); });
        Object.defineProperty(Reflect.get(h.flow, 'ownedState'), 'retireIfUnshared', { value: override });
        commitJointModelRestore(h.scenes, h.flow, plan);
        expect(override).not.toHaveBeenCalled();
        expect(oldCap.current()).toBe(false); expect(oldCap.native.current()).toBe(false);
        expect(() => oldCap.native.admit(0)).toThrow('changed');
        expect(h.flow.isContinuationCheckpointCurrent(old)).toBe(false);
    });

    it('retains nested macro/choice provenance and fresh future occurrence IDs', async () => {
        const h = await fixture({ A: [{ name: 'outer', type: 'call' }, line('Tail')] }, {
            inner: [{ options: [{ commands: [line('Picked')], label: 'Pick' }], type: 'choice' }], outer: [{ name: 'inner', type: 'call' }],
        });
        const context = h.flow.currentPresentationContext!; const wire = h.flow.captureSaveContinuation();
        expect(context.provenance.frames).toHaveLength(2);
        const { plan } = await primary(h, pooled([{ continuation: wire, scene: 'A' }]));
        const [handle] = commitJointModelRestore(h.scenes, h.flow, plan).historicalSources;
        const rollback = await prepareJointCheckpointRestore(h.scenes, h.flow, handle); commitJointModelRestore(h.scenes, h.flow, rollback);
        await h.flow.playNext(); const restored = h.flow.currentPresentationContext!;
        expect(restored.provenance.origin).toEqual(context.provenance.origin); expect(restored.occurrence).toBeGreaterThan(context.occurrence);
        expect(restored.provenance.frames.map(frame => frame.macro)).toEqual(['outer', 'inner']);
        const selected = (h.scenes.readAuthoredUnit({ kind: 'macro', name: 'inner' })![0].options as { commands: Script }[])[0].commands;
        injectChildren(h.flow, selected, restored, ['options', 0, 'commands']); h.flow.completePresentation('choice'); await h.flow.playNext();
        expect(h.flow.currentPresentationContext?.provenance.origin).toMatchObject({ address: { path: [0, 'options', 0, 'commands', 0], unit: { kind: 'macro', name: 'inner' } }, kind: 'authored' });
    });

    it('pools sixteen actual 8k materialized points including verified provenance within both budgets', async () => {
        const script = Array.from({ length: 8000 }, (_, index) => ({ lineId: `line-${index}`, speaker: 'Guide', text: `${index}: Chapter prose café. ${'A quiet sentence. '.repeat(4)}`, type: 'dialogue' }));
        const h = await fixture({ A: script }); const points: { continuation: FlowContinuation; scene: string }[] = [];
        for (let index = 0; index < 16; index++) {
            if (index) await h.flow.playNext();
            const handle = h.flow.captureContinuationCheckpoint(); const continuation = h.flow.materializeContinuationCheckpoint(handle);
            expect(continuation.provenance?.version).toBe(1); points.push({ continuation, scene: 'A' });
        }
        const input = pooled(points); expect(input.sources).toHaveLength(1); expect(input.units.length).toBeGreaterThan(0);
        expect(new TextEncoder().encode(JSON.stringify(input)).length).toBeLessThan(8 * 1024 * 1024);
        const { plan } = await primary(h, input); const receipt = commitJointModelRestore(h.scenes, h.flow, plan);
        expect(receipt.historicalSources).toHaveLength(16); expect(receipt.historicalSources.every(handle => h.flow.isContinuationCheckpointCurrent(handle))).toBe(true);
        expect(h.flow.continuationCheckpointStats().logicalBytes).toBeLessThanOrEqual(16 * 1024 * 1024);
        const rollback = await prepareJointCheckpointRestore(h.scenes, h.flow, receipt.historicalSources[0]); commitJointModelRestore(h.scenes, h.flow, rollback);
        await h.flow.playNext(); expect(h.flow.currentPresentationContext?.provenance.origin.kind).toBe('authored');
    }, 120_000);
});
