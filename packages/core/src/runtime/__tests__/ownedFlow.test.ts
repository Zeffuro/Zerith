import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import type { BaseCommand, ExecutionContext } from '../../types';

import { BlockHandler } from '../../handlers/BlockHandler';
import { CallHandler } from '../../handlers/CallHandler';
import { ChoiceHandler } from '../../handlers/ChoiceHandler';
import { ForHandler } from '../../handlers/ForHandler';
import { IfHandler } from '../../handlers/IfHandler';
import { WhileHandler } from '../../handlers/WhileHandler';
import { EventBus } from '../../managers/EventBus';
import { FlowManager } from '../../managers/FlowManager';
import { SceneManager } from '../../managers/SceneManager';
import { SchemaRegistry } from '../../schemas';
import { generatedProvenance } from '../commandProvenance';

vi.mock('../../handlers/choice/ChoiceRenderer', () => ({ captureChoiceRendering() {}, ChoiceRenderer: class { create() {} destroy() {} setSelected() {} } }));
const line = (text: string): BaseCommand => ({ lineId: 'shared', speaker: '', text, type: 'dialogue' });
async function fixture(scripts: Record<string, BaseCommand[]>, macros: Record<string, BaseCommand[]> = {}, owned = true) {
    const events = new EventBus(); const logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn() };
    const scenes = new SceneManager({ assets: { preloadSceneAssets: async () => {} }, events, logger });
    if (owned) scenes.loadOwnedContent(scripts, macros);
    else { scenes.loadScenes(scripts); for (const [name, script] of Object.entries(macros)) scenes.registerTemplate(name, script); }
    await scenes.jumpToScene('A');
    const flow = new FlowManager({ events, handlers: new Map(), logger: logger as never, scenes });
    const seen: { command: BaseCommand; context: ExecutionContext }[] = [];
    flow.registerHandlers([new CallHandler(logger as never, scenes, flow), new BlockHandler(flow), new ForHandler(flow),
        new IfHandler(flow, { has: () => false } as never, { get: () => true } as never),
        new WhileHandler(flow, logger as never, { has: () => false } as never, { get: () => true } as never),
        { autoNext: false, execute: (command, context) => { seen.push({ command, context: context! }); }, type: 'dialogue' },
        { autoNext: false, execute: () => {}, type: 'choice' }, { autoNext: true, execute: () => {}, type: 'set' },
        { autoNext: true, execute: async command => { await scenes.jumpToScene(String(command.to)); }, type: 'jump' }]);
    return { events, flow, logger, scenes, seen };
}
async function settle() { for (let index = 0; index < 60; index++) await Promise.resolve(); }
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); Reflect.deleteProperty(SchemaRegistry.schemas, 'plugin.liveOwned'); });

describe('opt-in live owned Flow continuation checkpoints', () => {
    it('captures actual settled Flow without serializing, validating schemas or importing a full save', async () => {
        const context = await fixture({ A: [line('first'), line('second')] }); context.flow.start(); await settle();
        const json = vi.spyOn(JSON, 'stringify'); const schema = vi.spyOn(SchemaRegistry, 'getCommandSchema'); const save = vi.spyOn(context.flow, 'captureSaveContinuation');
        const first = context.flow.captureContinuationCheckpoint(); await context.flow.playNext(); const second = context.flow.captureContinuationCheckpoint();
        const calls = [json.mock.calls.length, schema.mock.calls.length, save.mock.calls.length]; json.mockRestore(); schema.mockRestore(); save.mockRestore();
        expect(calls).toEqual([0, 0, 0]);
        expect(context.flow.materializeContinuationCheckpoint(first).replay?.command.text).toBe('first');
        expect(context.flow.materializeContinuationCheckpoint(second).replay?.command.text).toBe('second');
    });

    it('severs caller mutation and preserves legacy mutable aliases without allowing a mixed cheap path', async () => {
        const root = line('before'); const context = await fixture({ A: [root] }); root.text = 'caller changed';
        context.flow.start(); await settle(); expect(context.seen[0].command.text).toBe('before'); expect(Object.isFrozen(root)).toBe(false);
        expect(() => { context.seen[0].command.text = 'handler changed'; }).toThrow();
        expect(context.flow.materializeContinuationCheckpoint(context.flow.captureContinuationCheckpoint()).replay?.command.text).toBe('before');
        const legacyRoot = line('legacy'); const legacy = await fixture({ A: [legacyRoot] }, {}, false); legacyRoot.text = 'mutable';
        legacy.flow.start(); await settle(); expect(legacy.seen[0].command.text).toBe('mutable');
        expect(() => legacy.flow.captureContinuationCheckpoint()).toThrow(/owned/);
    });

    it('retains queued A tail and nested macro callsite capabilities after jump B, refusing old A/template replacement', async () => {
        const context = await fixture({ A: [{ name: 'outer', type: 'call' }], B: [line('B root')] },
            { inner: [{ to: 'B', type: 'jump' }, line('A first'), line('A tail')], outer: [{ name: 'inner', type: 'call' }, line('outer tail')] });
        context.flow.start(); await settle(); expect(context.scenes.currentSceneName).toBe('B');
        const first = context.flow.captureContinuationCheckpoint();
        const saved = context.flow.materializeContinuationCheckpoint(first);
        expect(saved.provenance?.replay?.frames.map(frame => frame.macro)).toEqual(['outer', 'inner']);
        expect(saved.provenance?.replay?.frames[0].callsite?.unit.name).toBe('A');
        context.scenes.addScene('unused', [line('unrelated')]); expect(context.flow.materializeContinuationCheckpoint(first).replay?.command.text).toBe('A first');
        context.scenes.addScene('A', [{ name: 'changed', type: 'call' }]);
        expect(() => context.flow.captureContinuationCheckpoint()).toThrow(/replaced/); expect(() => context.flow.materializeContinuationCheckpoint(first)).toThrow(/replaced/);
        const other = await fixture({ A: [{ name: 'macro', type: 'call' }] }, { macro: [line('old'), line('tail')] }); other.flow.start(); await settle();
        const old = other.flow.captureContinuationCheckpoint(); other.scenes.registerTemplate('macro', [line('new')]);
        expect(() => other.flow.captureContinuationCheckpoint()).toThrow(/replaced/); expect(() => other.flow.materializeContinuationCheckpoint(old)).toThrow(/replaced/);
    });

    it.each(['for', 'while'] as const)('tracks source identities and occurrence metadata through %s generated controls', async type => {
        const loop: BaseCommand = type === 'for' ? { body: [line('body')], from: 0, to: 2, type } : { body: [line('body')], key: 'flag', maxIterations: 3, type };
        const context = await fixture({ A: [{ name: 'macro', type: 'call' }] }, { macro: [{ commands: [loop], type: 'block' }] });
        context.flow.start(); await settle(); const first = context.flow.captureContinuationCheckpoint();
        await context.flow.playNext(); const second = context.flow.captureContinuationCheckpoint();
        expect(context.seen.at(-1)?.context.provenance.origin).toEqual({ address: { path: [0, 'commands', 0, 'body', 0], unit: { kind: 'macro', name: 'macro' } }, kind: 'authored' });
        expect(context.seen.at(-1)?.context.provenance.iterations[0].index).toBe(1);
        expect(context.flow.materializeContinuationCheckpoint(first).provenance?.replay?.iterations[0].index).toBe(0);
        expect(context.flow.materializeContinuationCheckpoint(second).provenance?.replay?.iterations[0].index).toBe(1);
    });

    it('captures real pending choice then inherits its owned source in the async selected macro closure', async () => {
        vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 0; });
        const context = await fixture({ A: [{ name: 'outer', type: 'call' }] }, { inner: [line('selected')], outer: [{ options: [{ commands: [{ name: 'inner', type: 'call' }], label: 'Pick' }], type: 'choice' }] });
        context.flow.registerHandler(new ChoiceHandler({} as never, context.events, context.flow)); context.flow.start(); await settle();
        const pending = context.flow.captureContinuationCheckpoint(); expect(context.flow.materializeContinuationCheckpoint(pending).replay?.kind).toBe('choice');
        context.events.emit('input:choose', 0); await settle();
        const selected = context.flow.materializeContinuationCheckpoint(context.flow.captureContinuationCheckpoint());
        expect(selected.replay?.command.text).toBe('selected'); expect(selected.provenance?.replay?.frames[1].callsite?.path).toEqual([0, 'options', 0, 'commands', 0]);
    });

    it('fences source suspensions, resets and cross-Flow handles while retaining validated import ownership', async () => {
        const context = await fixture({ A: [line('first')] }); context.flow.start(); await settle(); const checkpoint = context.flow.captureContinuationCheckpoint();
        const release = context.flow.acquireSuspension(); expect(() => context.flow.captureContinuationCheckpoint()).toThrow(/settled/); release();
        const other = await fixture({ A: [line('other')] }); other.flow.start(); await settle(); expect(() => other.flow.materializeContinuationCheckpoint(checkpoint)).toThrow();
        const saved = context.flow.captureSaveContinuation(); context.flow.stop(); expect(() => context.flow.materializeContinuationCheckpoint(checkpoint)).toThrow();
        const prepared = await context.scenes.prepareSaveRestore('A', 0, saved); context.scenes.commitSaveRestore(prepared); context.flow.restoreSaveContinuation(saved); context.flow.start(); await settle();
        expect(context.seen.at(-1)?.command.text).toBe('first'); expect(context.flow.currentPresentationContext?.provenance.origin.kind).toBe('authored');
        expect(context.flow.materializeContinuationCheckpoint(context.flow.captureContinuationCheckpoint()).replay?.command.text).toBe('first');
    });
    it.each(['dialogue', 'choice', 'while'] as const)('rebinds imported %s source bodies before subsequent live owned captures', async type => {
        vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 0; });
        const body: BaseCommand = type === 'choice' ? { options: [{ commands: [{ name: 'inner', type: 'call' }], label: 'Pick' }], type }
            : (type === 'while' ? { body: [line('loop')], key: 'flag', maxIterations: 3, type } : line('first'));
        const context = await fixture({ A: [{ name: 'outer', type: 'call' }] }, { inner: [line('selected')], outer: [body, line('tail')] });
        if (type === 'choice') context.flow.registerHandler(new ChoiceHandler({} as never, context.events, context.flow));
        context.flow.start(); await settle();
        const saved = context.flow.materializeContinuationCheckpoint(context.flow.captureContinuationCheckpoint());
        context.flow.stop(); const prepared = await context.scenes.prepareSaveRestore('A', 0, saved); context.scenes.commitSaveRestore(prepared);
        context.flow.restoreSaveContinuation(saved); context.flow.start(); await settle();
        if (type === 'choice') expect(() => context.flow.captureContinuationCheckpoint()).toThrow(/settled/);
        else { const replay = context.flow.captureContinuationCheckpoint(); expect(context.flow.materializeContinuationCheckpoint(replay).provenance?.replay?.origin.kind).toBe('authored'); }
        if (type === 'choice') context.events.emit('input:choose', 0); else await context.flow.playNext();
        await settle();
        const next = context.flow.materializeContinuationCheckpoint(context.flow.captureContinuationCheckpoint());
        expect(next.provenance?.replay?.origin.kind).toBe('authored');
        if (type === 'choice') expect(next.provenance?.replay?.frames.map(frame => frame.macro)).toEqual(['outer', 'inner']);
        if (type === 'while') expect(next.provenance?.replay?.iterations[0].index).toBe(1);
    });

    it('refuses checkpoints during direct in-flight work even when public isBusy is false', async () => {
        const context = await fixture({ A: [line('settled')] }); context.flow.start(); await settle();
        const owner = context.flow.currentPresentationContext!;
        let release!: () => void;
        context.flow.registerHandler({ autoNext: true, execute: () => new Promise<void>(resolve => { release = resolve; }), type: 'plugin.delay' });
        const pending = context.flow.runCommand({ type: 'plugin.delay' }, { owner, provenance: generatedProvenance(owner, 'test-delay') });
        expect(context.flow.isBusy).toBe(false); expect(() => context.flow.captureContinuationCheckpoint()).toThrow(/settled/);
        release(); await pending; expect(() => context.flow.captureContinuationCheckpoint()).not.toThrow();
    });

    it('releases completed public context ownership instead of retaining replaced units through diagnostic references', async () => {
        const context = await fixture({ A: [{ name: 'macro', type: 'call' }, line('root')] }, { macro: [line('old macro')] });
        context.flow.start(); await settle(); const past = context.flow.currentPresentationContext!; const oldCommand = context.seen[0].command;
        await context.flow.playNext(); context.scenes.registerTemplate('macro', [line('replacement')]);
        context.flow.injectCommands([oldCommand], { entries: [past.provenance], owner: past });
        await context.flow.playNext();
        expect(context.flow.currentPresentationContext?.provenance.origin.kind).toBe('unknown');
        expect(context.flow.materializeContinuationCheckpoint(context.flow.captureContinuationCheckpoint()).replay?.command.text).toBe('old macro');
    });

    it('refuses choices without a current active shown event and ignores late shown events', async () => {
        const context = await fixture({ A: [{ options: [{ label: 'Pick' }], type: 'choice' }] });
        context.events.on('flow:execution', () => context.events.emit('choice:shown', 1));
        context.flow.start(); await settle(); expect(() => context.flow.captureContinuationCheckpoint()).toThrow(/settled/);
        context.events.emit('choice:shown', 1); expect(() => context.flow.captureContinuationCheckpoint()).toThrow(/settled/);
    });

    it('preserves finite opaque type-shaped payloads without treating their nested fields as executable loops', async () => {
        const raw = line('payload'); raw.metadata = { item: { maxIterations: 0, type: 'while' }, plugin: { step: 0, type: 'for' } };
        const context = await fixture({ A: [raw] }); context.flow.start(); await settle();
        const result = context.flow.materializeContinuationCheckpoint(context.flow.captureContinuationCheckpoint());
        expect(result.replay?.command.metadata).toEqual(raw.metadata);
    });

    it('retires dynamic admission after a refinement resets Flow without stopping the newer execution', async () => {
        const context = await fixture({ A: [line('held')] }); context.flow.start(); await settle();
        let mutate: (() => void) | undefined = () => context.flow.reset();
        SchemaRegistry.register('plugin.liveOwned', z.object({ type: z.literal('plugin.liveOwned') }).refine(() => { const callback = mutate; mutate = undefined; callback?.(); return true; }));
        const execute = vi.fn(); context.flow.registerHandler({ autoNext: true, execute, type: 'plugin.liveOwned' });
        context.flow.injectCommands([{ type: 'plugin.liveOwned' }]); await context.flow.playNext();
        expect(execute).not.toHaveBeenCalled(); expect(context.flow.isStarted).toBe(true); expect(context.logger.error).not.toHaveBeenCalled();
    });

    it('retires dynamic admission after a refinement replaces its owned source catalog', async () => {
        const context = await fixture({ A: [line('held')] }); context.flow.start(); await settle();
        let mutate: (() => void) | undefined = () => context.scenes.loadOwnedContent({ A: [line('new session')] });
        SchemaRegistry.register('plugin.liveOwned', z.object({ type: z.literal('plugin.liveOwned') }).refine(() => { const callback = mutate; mutate = undefined; callback?.(); return true; }));
        const execute = vi.fn(); context.flow.registerHandler({ autoNext: true, execute, type: 'plugin.liveOwned' });
        context.flow.injectCommands([{ type: 'plugin.liveOwned' }]); await context.flow.playNext();
        expect(execute).not.toHaveBeenCalled(); expect(context.flow.isStarted).toBe(false);
    });

    it('does not inherit authored identity from another Flow with the same generation', async () => {
        const source = await fixture({ A: [line('foreign')] }); source.flow.start(); await settle();
        const target = await fixture({ A: [line('target')] }); target.flow.start(); await settle();
        const owner = source.flow.currentPresentationContext!;
        target.flow.injectCommands([source.seen[0].command], { entries: [owner.provenance], owner }); await target.flow.playNext();
        const saved = target.flow.materializeContinuationCheckpoint(target.flow.captureContinuationCheckpoint());
        expect(saved.replay?.command.text).toBe('foreign'); expect(saved.provenance?.replay?.origin.kind).toBe('unknown');
    });

    it('bounds the whole dynamic input before invoking schemas or admitting a partial queue', async () => {
        const context = await fixture({ A: [line('held')] }); context.flow.start(); await settle();
        SchemaRegistry.register('plugin.liveOwned', z.object({ type: z.literal('plugin.liveOwned') }));
        const schema = vi.spyOn(SchemaRegistry, 'getCommandSchema');
        context.flow.injectCommands(Array.from({ length: 50_001 }, () => ({ type: 'plugin.liveOwned' })));
        expect(schema).not.toHaveBeenCalled(); expect(context.flow.isStarted).toBe(false); expect(context.logger.error).toHaveBeenCalled();
    });

    it('revalidates refinement closure changes at materialization and the actual owned Flow restore boundary', async () => {
        let valid = true;
        SchemaRegistry.register('plugin.liveOwned', z.object({ type: z.literal('plugin.liveOwned') }).refine(() => valid));
        const context = await fixture({ A: [line('held'), { type: 'plugin.liveOwned' }] }); context.flow.start(); await settle();
        const checkpoint = context.flow.captureContinuationCheckpoint(); const saved = context.flow.materializeContinuationCheckpoint(checkpoint);
        context.flow.stop(); const prepared = await context.scenes.prepareSaveRestore('A', 0, saved); context.scenes.commitSaveRestore(prepared);
        valid = false;
        expect(() => context.flow.restoreSaveContinuation(saved)).toThrow(/cannot be restored/);
        valid = true; context.flow.restoreSaveContinuation(saved); context.flow.start(); await settle();
        const current = context.flow.captureContinuationCheckpoint(); valid = false;
        expect(() => context.flow.materializeContinuationCheckpoint(current)).toThrow(/no longer validates/);
    });

    it('retires actual Flow restore when its first schema callback resets execution', async () => {
        let mutate: (() => void) | undefined;
        SchemaRegistry.register('plugin.liveOwned', z.object({ type: z.literal('plugin.liveOwned') }).refine(() => { const callback = mutate; mutate = undefined; callback?.(); return true; }));
        const context = await fixture({ A: [line('held'), { type: 'plugin.liveOwned' }] }); context.flow.start(); await settle();
        const saved = context.flow.materializeContinuationCheckpoint(context.flow.captureContinuationCheckpoint());
        context.flow.stop(); const prepared = await context.scenes.prepareSaveRestore('A', 0, saved); context.scenes.commitSaveRestore(prepared);
        mutate = () => context.flow.reset();
        expect(() => context.flow.restoreSaveContinuation(saved)).toThrow(/cannot be restored/);
        expect(context.flow.currentPresentationContext).toBeUndefined();
    });

});
