import { afterEach, describe, expect, it, vi } from 'vitest';

import { EventBus } from '../../managers/EventBus';
import { FlowManager } from '../../managers/FlowManager';
import { SceneManager } from '../../managers/SceneManager';
import { SchemaRegistry } from '../../schemas';
import { commitJointModelRestore, prepareJointCheckpointRestore, prepareJointModelRestore } from '../jointModelRestore';
import { captureJointFlowHandlers } from '../jointRestoreRegistry';

async function fixture() {
    const events = new EventBus(), logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn() };
    const scenes = new SceneManager({ assets: { preloadSceneAssets: async () => {} }, events, logger });
    scenes.loadOwnedContent({ A: ['first', 'second', 'third'].map(text => ({ speaker: '', text, type: 'dialogue' })) }); await scenes.jumpToScene('A');
    const flow = new FlowManager({ events, handlers: new Map(), logger: logger as never, scenes });
    flow.registerHandler({ autoNext: false, execute: () => {}, type: 'dialogue' }); flow.start(); for (let index = 0; index < 25; index++) await Promise.resolve();
    const first = flow.captureContinuationCheckpoint(); await flow.playNext(); const second = flow.captureContinuationCheckpoint(); await flow.playNext(); const third = flow.captureContinuationCheckpoint();
    return { events, first, flow, scenes, second, third };
}
afterEach(() => vi.restoreAllMocks());

describe('owned checkpoint source capabilities', () => {
    it('carries the same-session pool through real rollback and forks fresh execution contexts', async () => {
        const context = await fixture(); const previous = context.flow.currentPresentationContext;
        const plan = await prepareJointCheckpointRestore(context.scenes, context.flow, context.first); commitJointModelRestore(context.scenes, context.flow, plan);
        expect([context.first, context.second, context.third].map(handle => context.flow.isContinuationCheckpointCurrent(handle))).toEqual([true, true, true]);
        expect(context.flow.currentPresentationContext).toBeUndefined(); await context.flow.playNext();
        expect(context.flow.currentPresentationContext).not.toBe(previous); expect(context.flow.captureSaveContinuation().replay?.command.text).toBe('first');
        const backAgain = await prepareJointCheckpointRestore(context.scenes, context.flow, context.second); commitJointModelRestore(context.scenes, context.flow, backAgain); await context.flow.playNext();
        expect(context.flow.captureSaveContinuation().replay?.command.text).toBe('second'); expect(context.flow.isContinuationCheckpointCurrent(context.first)).toBe(true);
    });

    it('retires all retained handles on ordinary save load instead of accepting a caller retain flag', async () => {
        const context = await fixture(); const saved = context.flow.materializeContinuationCheckpoint(context.first);
        const plan = await prepareJointModelRestore(context.scenes, context.flow, 'A', 0, saved); commitJointModelRestore(context.scenes, context.flow, plan);
        expect([context.first, context.second, context.third].some(handle => context.flow.isContinuationCheckpointCurrent(handle))).toBe(false);
        await expect(prepareJointCheckpointRestore(context.scenes, context.flow, context.first)).rejects.toThrow(/expired/);
    });

    it('checks current and releases exactly owned handles without schemas, JSON, events or foreign side effects', async () => {
        const context = await fixture(), other = await fixture();
        const json = vi.spyOn(JSON, 'stringify'), schema = vi.spyOn(SchemaRegistry, 'getCommandSchema');
        const results = [context.flow.isContinuationCheckpointCurrent(context.first), other.flow.isContinuationCheckpointCurrent(context.first),
            other.flow.releaseContinuationCheckpoint(context.first), context.flow.releaseContinuationCheckpoint(context.first), context.flow.isContinuationCheckpointCurrent(context.first)];
        expect(results).toEqual([true, false, false, true, false]); expect(json).not.toHaveBeenCalled(); expect(schema).not.toHaveBeenCalled();
    });

    it('retires a prepared rollback when its source is released or authored content is replaced', async () => {
        const context = await fixture(); const plan = await prepareJointCheckpointRestore(context.scenes, context.flow, context.first);
        context.flow.releaseContinuationCheckpoint(context.first); expect(() => commitJointModelRestore(context.scenes, context.flow, plan)).toThrow(/retired/);
        expect(context.flow.captureSaveContinuation().replay?.command.text).toBe('third');
        context.scenes.addScene('A', []); expect(context.flow.isContinuationCheckpointCurrent(context.second)).toBe(false);
        await expect(prepareJointCheckpointRestore(context.scenes, context.flow, {})).rejects.toThrow(/expired/);
    });
    it('restores the checkpoint authored scene after navigating elsewhere while retaining the same pool', async () => {
        const context = await fixture(); context.scenes.addScene('B', [{ speaker: '', text: 'B root', type: 'dialogue' }]); await context.scenes.jumpToScene('B');
        expect(context.flow.isContinuationCheckpointCurrent(context.first)).toBe(true);
        const plan = await prepareJointCheckpointRestore(context.scenes, context.flow, context.first); commitJointModelRestore(context.scenes, context.flow, plan); await context.flow.playNext();
        expect(context.scenes.currentSceneName).toBe('A'); expect(context.flow.currentPresentationContext?.executionScene).toBe('A');
        expect(context.flow.captureSaveContinuation().replay?.command.text).toBe('first'); expect(context.flow.isContinuationCheckpointCurrent(context.second)).toBe(true);
    });

    it('retires preparation when a materialization refinement resets its owner', async () => {
        const context = await fixture(), previous = SchemaRegistry.get('dialogue')!; let mutate: (() => void) | undefined = () => context.flow.reset();
        SchemaRegistry.register('dialogue', previous.refine(() => { const callback = mutate; mutate = undefined; callback?.(); return true; }));
        try { await expect(prepareJointCheckpointRestore(context.scenes, context.flow, context.first)).rejects.toThrow(/changed/); expect(context.scenes.currentIndex).toBe(3); }
        finally { SchemaRegistry.register('dialogue', previous); }
    });

    it('leaves live presentation and shared handles intact when fresh commit refinement rejects', async () => {
        const context = await fixture(), previous = SchemaRegistry.get('dialogue')!; let valid = true;
        SchemaRegistry.register('dialogue', previous.refine(() => valid));
        try {
            const plan = await prepareJointCheckpointRestore(context.scenes, context.flow, context.first); const presentation = context.flow.currentPresentationContext;
            valid = false; expect(() => commitJointModelRestore(context.scenes, context.flow, plan)).toThrow(/fresh validation/);
            expect(context.flow.currentPresentationContext).toBe(presentation); expect(context.flow.isContinuationCheckpointCurrent(context.first)).toBe(true);
        } finally { SchemaRegistry.register('dialogue', previous); }
    });

    it('never invokes a forged owned-state getter in current or release', async () => {
        const context = await fixture(); const descriptor = Object.getOwnPropertyDescriptor(context.flow, 'ownedState')!, getter = vi.fn();
        Object.defineProperty(context.flow, 'ownedState', { configurable: true, get: getter });
        expect(context.flow.isContinuationCheckpointCurrent(context.first)).toBe(false); expect(context.flow.releaseContinuationCheckpoint(context.first)).toBe(false);
        expect(getter).not.toHaveBeenCalled(); Object.defineProperty(context.flow, 'ownedState', descriptor);
    });

    it('skips reset exclusions by exact registered command key and preserves default resets', async () => {
        const context = await fixture(); const bgm = vi.fn(), dialogue = vi.fn(), sfx = vi.fn();
        context.flow.registerHandlers([{ execute: () => {}, reset: bgm, type: 'bgm' }, { execute: () => {}, reset: sfx, type: 'sfx' }, { execute: () => {}, reset: dialogue, type: 'dialogue' }]);
        context.flow.resetHandlers(['bgm', 'sfx']); expect(bgm).not.toHaveBeenCalled(); expect(sfx).not.toHaveBeenCalled(); expect(dialogue).toHaveBeenCalledOnce();
        context.flow.resetHandlers(); expect(bgm).toHaveBeenCalledOnce(); expect(sfx).toHaveBeenCalledOnce(); expect(dialogue).toHaveBeenCalledTimes(2);
    });

    it('permits a context-owned settled dialogue before auto delay while foreign in-flight work still blocks capture', async () => {
        const context = await fixture(), other = await fixture(); let release!: () => void; let marked = false; let before = true;
        context.flow.registerHandler({ autoNext: false, execute: (_command, execution) => {
            before = context.flow.currentPresentationSettled;
            expect(context.flow.markPresentationSettled(other.flow.currentPresentationContext!)).toBe(false);
            marked = context.flow.markPresentationSettled(execution!);
            return new Promise<void>(resolve => { release = resolve; });
        }, type: 'dialogue' });
        context.flow.injectCommands([{ speaker: '', text: 'Settled before sleep', type: 'dialogue' }]); const pending = context.flow.playNext();
        for (let index = 0; index < 30; index++) await Promise.resolve();
        expect(before).toBe(false); expect(marked).toBe(true); expect(context.flow.isBusy).toBe(true); expect(context.flow.currentPresentationSettled).toBe(true);
        const handle = context.flow.captureContinuationCheckpoint(); expect(context.flow.isContinuationCheckpointCurrent(handle)).toBe(true);
        let releaseOther!: () => void; context.flow.registerHandler({ execute: () => new Promise<void>(resolve => { releaseOther = resolve; }), type: 'plugin.delay' });
        const otherWork = context.flow.runCommand({ type: 'plugin.delay' }); expect(context.flow.currentPresentationSettled).toBe(false); expect(() => context.flow.captureContinuationCheckpoint()).toThrow(/settled/);
        releaseOther(); await otherWork; expect(context.flow.currentPresentationSettled).toBe(true); const old = context.flow.currentPresentationContext!;
        context.flow.reset(); expect(context.flow.currentPresentationSettled).toBe(false); expect(context.flow.markPresentationSettled(old)).toBe(false); release(); await pending;
    });

    it.each(['additional', 'transient'] as const)('captures handler identities and retires %s callback registration before adoption', async kind => {
        const context = await fixture(), previous = SchemaRegistry.get('dialogue')!; const table = captureJointFlowHandlers(context.flow);
        expect(Object.isFrozen(table)).toBe(true); expect(Object.isFrozen(table[0])).toBe(true); expect(Object.isFrozen(table[0][1])).toBe(false);
        let mutate: (() => void) | undefined;
        SchemaRegistry.register('dialogue', previous.refine(() => { const callback = mutate; mutate = undefined; callback?.(); return true; }));
        try {
            const plan = await prepareJointCheckpointRestore(context.scenes, context.flow, context.first); const presentation = context.flow.currentPresentationContext;
            mutate = () => {
                if (kind === 'additional') context.flow.registerHandler({ execute: () => {}, type: 'plugin.new' });
                else { const original = context.flow.getHandler('dialogue')!; context.flow.registerHandler({ execute: () => {}, type: 'dialogue' }); context.flow.registerHandler(original); }
            };
            expect(() => commitJointModelRestore(context.scenes, context.flow, plan)).toThrow(/ownership/);
            expect(context.flow.currentPresentationContext).toBe(presentation); expect(context.scenes.currentIndex).toBe(3);
        } finally { SchemaRegistry.register('dialogue', previous); }
    });

    it('does not infer settlement from isBusy false during a direct current-dialogue execution', async () => {
        const context = await fixture(); const previous = context.flow.currentPresentationContext!; let release!: () => void;
        context.flow.registerHandler({ execute: () => new Promise<void>(resolve => { release = resolve; }), type: 'dialogue' });
        const pending = context.flow.runCommand(context.scenes.getCommandAt(2)!, { provenance: previous.provenance }, false);
        expect(context.flow.isBusy).toBe(false); expect(context.flow.currentPresentationSettled).toBe(false); expect(() => context.flow.captureContinuationCheckpoint()).toThrow(/settled/);
        release(); await pending; expect(context.flow.currentPresentationSettled).toBe(true);
    });

    it.each([false, true])('never treats a throwing dialogue as settled after an early mark=%s', async earlyMark => {
        const context = await fixture();
        context.flow.registerHandler({ execute: (_command, execution) => { if (earlyMark) expect(context.flow.markPresentationSettled(execution!)).toBe(true); throw new Error('Draw failed'); }, type: 'dialogue' });
        context.flow.injectCommands([{ speaker: '', text: 'Failed draw', type: 'dialogue' }]); await context.flow.playNext();
        expect(context.flow.isBusy).toBe(false); expect(context.flow.currentPresentationSettled).toBe(false);
        expect(() => context.flow.captureContinuationCheckpoint()).toThrow(/settled/);
    });

    it('clears shown-choice readiness when that same choice handler rejects', async () => {
        const context = await fixture();
        context.flow.registerHandler({ execute: () => { context.events.emit('choice:shown', 1); expect(context.flow.currentPresentationSettled).toBe(true); throw new Error('Choice draw failed'); }, type: 'choice' });
        context.flow.injectCommands([{ options: [{ label: 'Pick' }], type: 'choice' }]); await context.flow.playNext();
        expect(context.flow.currentPresentationSettled).toBe(false); expect(() => context.flow.captureContinuationCheckpoint()).toThrow(/settled/);
    });

});
