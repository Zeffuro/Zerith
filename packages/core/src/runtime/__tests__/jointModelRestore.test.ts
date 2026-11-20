import { afterEach, describe, expect, it, vi } from 'vitest';

import type { FlowContinuation } from '../../managers/flowContinuation';
import type { BaseCommand } from '../../types';

import { CallHandler } from '../../handlers/CallHandler';
import { EventBus } from '../../managers/EventBus';
import { sourceFingerprint } from '../../managers/flowContinuation';
import { FlowManager } from '../../managers/FlowManager';
import { SceneManager } from '../../managers/SceneManager';
import { SchemaRegistry } from '../../schemas';
import { commitJointModelRestore, prepareJointModelRestore } from '../jointModelRestore';
import * as staging from '../jointRestoreStaging';

const line = (text: string): BaseCommand => ({ speaker: '', text, type: 'dialogue' });
async function fixture(owned = false, preloadSceneAssets = (commands: BaseCommand[]) => { void commands; return Promise.resolve(); }) {
    const events = new EventBus(), logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn() };
    const scripts = { A: [line('Old visible')], B: [line('Restored visible'), line('B tail')] };
    const scenes = new SceneManager({ assets: { preloadSceneAssets }, events, logger });
    if (owned) scenes.loadOwnedContent(scripts); else scenes.loadScenes(scripts); await scenes.jumpToScene('A');
    const flow = new FlowManager({ events, handlers: new Map(), logger: logger as never, scenes });
    const execute = vi.fn((command: BaseCommand) => { void command; }); flow.registerHandler({ autoNext: false, execute, type: 'dialogue' }); flow.start(); await settle();
    const target: FlowContinuation = { injectedCommands: [line('Injected tail')], nextIndex: 1, replay: { command: line('Restored visible'), kind: 'dialogue' },
        runtimeScript: scripts.B.map((command, originalIndex) => ({ command, kind: 'original', originalIndex })), sourceFingerprint: sourceFingerprint(scripts.B, []) };
    return { events, execute, flow, scenes, scripts, target };
}
async function settle() { for (let index = 0; index < 40; index++) await Promise.resolve(); }
afterEach(() => vi.restoreAllMocks());

describe('joint Scene and Flow model restoration', () => {
    it('leaves both live models unchanged when the fresh Flow stage rejects a valid primary', async () => {
        const context = await fixture(); const oldSchema = SchemaRegistry.get('dialogue')!;
        let valid = true;
        SchemaRegistry.register('dialogue', oldSchema.refine(() => valid));
        try {
            const plan = await prepareJointModelRestore(context.scenes, context.flow, 'B', 0, context.target);
            const before = context.flow.captureSaveContinuation(), presentation = context.flow.currentPresentationContext;
            const original = staging.stageJointFlow;
            vi.spyOn(staging, 'stageJointFlow').mockImplementation((...arguments_) => { valid = false; return original(...arguments_); });
            expect(() => commitJointModelRestore(context.scenes, context.flow, plan)).toThrow(/Flow continuation/);
            valid = true;
            expect(context.scenes.currentSceneName).toBe('A'); expect(context.scenes.currentIndex).toBe(1);
            expect(context.flow.currentPresentationContext).toBe(presentation); expect(context.flow.captureSaveContinuation()).toEqual(before);
            expect(() => commitJointModelRestore(context.scenes, context.flow, plan)).toThrow(/retired/);
        } finally { SchemaRegistry.register('dialogue', oldSchema); }
    });

    it('freshly rejects a changed closed-over refinement between async preparation and commit', async () => {
        const context = await fixture(), oldSchema = SchemaRegistry.get('dialogue')!;
        let valid = true;
        SchemaRegistry.register('dialogue', oldSchema.refine(() => valid));
        try {
            const plan = await prepareJointModelRestore(context.scenes, context.flow, 'B', 0, context.target);
            const presentation = context.flow.currentPresentationContext, revision = SchemaRegistry.revision;
            valid = false;
            expect(SchemaRegistry.revision).toBe(revision);
            expect(() => commitJointModelRestore(context.scenes, context.flow, plan)).toThrow(/fresh validation/);
            expect(context.scenes.currentSceneName).toBe('A'); expect(context.flow.currentPresentationContext).toBe(presentation);
        } finally { SchemaRegistry.register('dialogue', oldSchema); }
    });

    it('adopts both models without handlers or notifications and replays only on explicit continuation', async () => {
        const context = await fixture(); context.flow.pause();
        const plan = await prepareJointModelRestore(context.scenes, context.flow, 'B', 0, context.target);
        context.execute.mockClear(); const events = vi.spyOn(context.events, 'emit');
        commitJointModelRestore(context.scenes, context.flow, plan);
        expect(context.scenes.currentSceneName).toBe('B'); expect(context.scenes.currentIndex).toBe(1);
        expect(context.flow.isStarted).toBe(true); expect(context.flow.isPaused).toBe(true); expect(context.flow.currentPresentationContext).toBeUndefined();
        expect(context.execute).not.toHaveBeenCalled(); expect(events).not.toHaveBeenCalled(); expect(context.flow.isRestoringPresentation).toBe(false);
        expect(context.flow.captureSaveContinuation().replay?.command.text).toBe('Restored visible');
        context.flow.resume(); await settle(); expect(context.execute).toHaveBeenCalledTimes(1); expect(context.execute.mock.calls[0][0].text).toBe('Restored visible');
        expect(() => commitJointModelRestore(context.scenes, context.flow, plan)).toThrow(/used/);
    });
    it.each(['reset', 'catalog', 'navigation', 'source', 'template', 'registry'] as const)('retires validation when a schema callback changes %s ownership', async kind => {
        const context = await fixture(kind === 'catalog'), oldSchema = SchemaRegistry.get('dialogue')!;
        let mutate: (() => void) | undefined;
        SchemaRegistry.register('dialogue', oldSchema.refine(() => { const callback = mutate; mutate = undefined; callback?.(); return true; }));
        try {
            const plan = await prepareJointModelRestore(context.scenes, context.flow, 'B', 0, context.target);
            mutate = () => {
                if (kind === 'reset') context.flow.reset();
                if (kind === 'catalog') context.scenes.loadOwnedContent(context.scripts);
                if (kind === 'navigation') void context.scenes.jumpToScene('A', 0);
                if (kind === 'source') context.scripts.B[0].text = 'changed during validation';
                if (kind === 'template') context.scenes.registerTemplate('unused', [line('new template')]);
                if (kind === 'registry') SchemaRegistry.register('dialogue', oldSchema);
            };
            expect(() => commitJointModelRestore(context.scenes, context.flow, plan)).toThrow();
            expect(context.scenes.currentSceneName).toBe('A');
            expect(() => commitJointModelRestore(context.scenes, context.flow, plan)).toThrow(/retired/);
            await settle();
        } finally { SchemaRegistry.register('dialogue', oldSchema); }
    });

    it.each(['accessor', 'readonly'] as const)('refuses a schema-installed %s model descriptor before either adoption', async kind => {
        const context = await fixture(), oldSchema = SchemaRegistry.get('dialogue')!;
        const getter = vi.fn(); let mutate: (() => void) | undefined;
        SchemaRegistry.register('dialogue', oldSchema.refine(() => { const callback = mutate; mutate = undefined; callback?.(); return true; }));
        try {
            const plan = await prepareJointModelRestore(context.scenes, context.flow, 'B', 0, context.target);
            const before = Object.getOwnPropertyDescriptor(context.flow, 'pendingReplay')!;
            mutate = () => Object.defineProperty(context.flow, 'pendingReplay', kind === 'accessor' ? { configurable: true, get: getter } : { ...before, writable: false });
            expect(() => commitJointModelRestore(context.scenes, context.flow, plan)).toThrow(/ownership/);
            expect(context.scenes.currentSceneName).toBe('A'); expect(getter).not.toHaveBeenCalled();
            Object.defineProperty(context.flow, 'pendingReplay', before);
        } finally { SchemaRegistry.register('dialogue', oldSchema); }
    });

    it('never invokes a source accessor introduced during schema validation', async () => {
        const context = await fixture(), oldSchema = SchemaRegistry.get('dialogue')!;
        const getter = vi.fn(); let mutate: (() => void) | undefined;
        SchemaRegistry.register('dialogue', oldSchema.refine(() => { const callback = mutate; mutate = undefined; callback?.(); return true; }));
        try {
            const plan = await prepareJointModelRestore(context.scenes, context.flow, 'B', 0, context.target);
            mutate = () => Object.defineProperty(context.scripts.B[0], 'text', { configurable: true, enumerable: true, get: getter });
            expect(() => commitJointModelRestore(context.scenes, context.flow, plan)).toThrow(/ownership/);
            expect(context.scenes.currentSceneName).toBe('A'); expect(getter).not.toHaveBeenCalled();
        } finally { SchemaRegistry.register('dialogue', oldSchema); }
    });

    it('excludes foreign pairs, forged plans, old generations and successful second use', async () => {
        const context = await fixture(), other = await fixture();
        const plan = await prepareJointModelRestore(context.scenes, context.flow, 'B', 0, context.target);
        expect(() => commitJointModelRestore(other.scenes, other.flow, plan)).toThrow(/foreign/);
        expect(() => commitJointModelRestore(context.scenes, other.flow, plan)).toThrow(/foreign/);
        expect(() => commitJointModelRestore(context.scenes, context.flow, {})).toThrow(/foreign/);
        context.flow.reset(); expect(() => commitJointModelRestore(context.scenes, context.flow, plan)).toThrow(/changed/);
        const next = await prepareJointModelRestore(context.scenes, context.flow, 'B', 0, context.target);
        commitJointModelRestore(context.scenes, context.flow, next); expect(() => commitJointModelRestore(context.scenes, context.flow, next)).toThrow(/used/);
    });

    it('does not overwrite a newer successful reentrant restore', async () => {
        const context = await fixture(), oldSchema = SchemaRegistry.get('dialogue')!;
        let mutate: (() => void) | undefined;
        SchemaRegistry.register('dialogue', oldSchema.refine(() => { const callback = mutate; mutate = undefined; callback?.(); return true; }));
        try {
            const first = await prepareJointModelRestore(context.scenes, context.flow, 'B', 0, context.target);
            const newer = { ...context.target, injectedCommands: [line('Newer queue')] };
            const second = await prepareJointModelRestore(context.scenes, context.flow, 'B', 0, newer);
            mutate = () => commitJointModelRestore(context.scenes, context.flow, second);
            expect(() => commitJointModelRestore(context.scenes, context.flow, first)).toThrow(/ownership/);
            expect(context.scenes.currentSceneName).toBe('B'); expect(context.flow.captureSaveContinuation().injectedCommands[0].text).toBe('Newer queue');
        } finally { SchemaRegistry.register('dialogue', oldSchema); }
    });

    it('preserves nested owned macro ancestry and queued A dependencies after jumping to B', async () => {
        const events = new EventBus(), logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn() };
        const scenes = new SceneManager({ assets: { preloadSceneAssets: async () => {} }, events, logger });
        scenes.loadOwnedContent({ A: [{ name: 'outer', type: 'call' }], B: [line('B root')] },
            { inner: [{ to: 'B', type: 'jump' }, line('Macro visible'), line('Macro tail')], outer: [{ name: 'inner', type: 'call' }, line('Outer tail')] });
        await scenes.jumpToScene('A'); const flow = new FlowManager({ events, handlers: new Map(), logger: logger as never, scenes });
        flow.registerHandlers([new CallHandler(logger as never, scenes, flow), { autoNext: false, execute: () => {}, type: 'dialogue' },
            { autoNext: true, execute: async command => { await scenes.jumpToScene(String(command.to)); }, type: 'jump' }]);
        flow.start(); await settle(); expect(scenes.currentSceneName).toBe('B'); const saved = flow.captureSaveContinuation(); const oldCheckpoint = flow.captureContinuationCheckpoint();
        const plan = await prepareJointModelRestore(scenes, flow, 'B', 0, saved); commitJointModelRestore(scenes, flow, plan);
        expect(() => flow.materializeContinuationCheckpoint(oldCheckpoint)).toThrow(/session/);
        expect(() => flow.captureContinuationCheckpoint()).toThrow(/settled/); await flow.playNext();
        const replay = flow.currentPresentationContext!; expect(replay.executionScene).toBe('B');
        expect(replay.provenance.origin).toEqual({ address: { path: [1], unit: { kind: 'macro', name: 'inner' } }, kind: 'authored' });
        expect(replay.provenance.frames.map(frame => frame.macro)).toEqual(['outer', 'inner']);
        const checkpoint = flow.captureContinuationCheckpoint(); expect(flow.materializeContinuationCheckpoint(checkpoint).injectedCommands[0].text).toBe('Macro tail');
        scenes.addScene('A', []); expect(() => flow.materializeContinuationCheckpoint(checkpoint)).toThrow(/replaced/);
    });

    it('retires old asynchronous execution by generation without resetting handlers or losing the new presentation', async () => {
        const context = await fixture(); let release!: () => void;
        const execute = vi.fn((command: BaseCommand) => command.text === 'Blocking old' ? new Promise<void>(resolve => { release = resolve; }) : undefined), reset = vi.fn();
        context.flow.registerHandler({ autoNext: false, execute, reset, type: 'dialogue' });
        context.flow.injectCommands([line('Blocking old')]); const old = context.flow.playNext(); await settle(); expect(context.flow.isBusy).toBe(true);
        const plan = await prepareJointModelRestore(context.scenes, context.flow, 'B', 0, context.target); commitJointModelRestore(context.scenes, context.flow, plan);
        await context.flow.playNext(); const current = context.flow.currentPresentationContext; release(); await old; await settle();
        expect(context.flow.currentPresentationContext).toBe(current); expect(current?.executionScene).toBe('B'); expect(reset).not.toHaveBeenCalled();
        expect(execute.mock.calls.map(([command]) => command.text)).toEqual(['Blocking old', 'Restored visible']);
    });

    it('accepts JSON-equivalent undefined object fields and rejects unsupported custom participants before preload', async () => {
        const context = await fixture(); context.scripts.A[0].recording = undefined; context.scripts.B[0].recording = undefined;
        const plan = await prepareJointModelRestore(context.scenes, context.flow, 'B', 0, context.target); commitJointModelRestore(context.scenes, context.flow, plan);
        const prepare = vi.fn(); await expect(prepareJointModelRestore({ prepareSaveRestore: prepare }, {}, 'B', 0)).rejects.toThrow(/do not support/);
        expect(prepare).not.toHaveBeenCalled();
    });

    it('uses captured built-in adoption and never dispatches overridden reset/restore/clear methods', async () => {
        const context = await fixture(true);
        const plan = await prepareJointModelRestore(context.scenes, context.flow, 'B', 0, context.target);
        const forbidden = vi.fn(() => { throw new Error('overridden callback ran'); });
        vi.spyOn(context.flow, 'reset').mockImplementation(forbidden); vi.spyOn(context.flow, 'restoreSaveContinuation').mockImplementation(forbidden);
        vi.spyOn(context.scenes, 'commitSaveRestore').mockImplementation(forbidden); vi.spyOn(context.scenes, 'cancelSceneLoad').mockImplementation(forbidden);
        const internals = context.flow as unknown as { executingCommands: Set<unknown>; ownedState: { reset: () => void }; wakeSuspensionWaiters: () => void };
        internals.executingCommands.clear = forbidden; internals.ownedState.reset = forbidden; internals.wakeSuspensionWaiters = forbidden;
        commitJointModelRestore(context.scenes, context.flow, plan);
        expect(context.scenes.currentSceneName).toBe('B'); expect(context.flow.captureSaveContinuation().replay?.command.text).toBe('Restored visible');
        expect(forbidden).not.toHaveBeenCalled();
    });

    it('wakes retired old suspension waits while preserving the current caller-owned suspension', async () => {
        const context = await fixture(); const release = context.flow.acquireSuspension();
        context.flow.resume(); const waiting = context.flow.runCommand(line('Old suspended'));
        const plan = await prepareJointModelRestore(context.scenes, context.flow, 'B', 0, context.target);
        context.execute.mockClear(); commitJointModelRestore(context.scenes, context.flow, plan); await waiting;
        await context.flow.playNext(); expect(context.execute).not.toHaveBeenCalled();
        release(); await context.flow.playNext(); expect(context.execute).toHaveBeenCalledTimes(1);
        expect(context.execute.mock.calls[0][0].text).toBe('Restored visible');
    });

    it.each(['reset', 'source'] as const)('retires async preload preparation after %s changes', async kind => {
        let reached!: () => void, release!: () => void;
        const ready = new Promise<void>(resolve => { reached = resolve; });
        let calls = 0;
        const context = await fixture(false, async () => { if (++calls > 1) { reached(); await new Promise<void>(resolve => { release = resolve; }); } });
        const preparing = prepareJointModelRestore(context.scenes, context.flow, 'B', 0, context.target); await ready;
        if (kind === 'reset') context.flow.reset(); else context.scripts.B[0].text = 'replaced during preload';
        release(); await expect(preparing).rejects.toThrow(/changed/); expect(context.scenes.currentSceneName).toBe('A');
    });

    it('detects mutable legacy queued content changes even without a queue-version change', async () => {
        const context = await fixture(), oldSchema = SchemaRegistry.get('dialogue')!; const queued = line('Old queued');
        context.flow.injectCommands([queued]); let mutate: (() => void) | undefined;
        SchemaRegistry.register('dialogue', oldSchema.refine(() => { const callback = mutate; mutate = undefined; callback?.(); return true; }));
        try {
            const plan = await prepareJointModelRestore(context.scenes, context.flow, 'B', 0, context.target);
            mutate = () => { queued.text = 'mutated queue alias'; };
            expect(() => commitJointModelRestore(context.scenes, context.flow, plan)).toThrow(/ownership/);
            expect(context.scenes.currentSceneName).toBe('A'); expect(context.flow.captureSaveContinuation().injectedCommands[0].text).toBe('mutated queue alias');
        } finally { SchemaRegistry.register('dialogue', oldSchema); }
    });

    it('refuses a nested private queue accessor without invoking it at the pure ownership boundary', async () => {
        const context = await fixture(), oldSchema = SchemaRegistry.get('dialogue')!;
        const getter = vi.fn(); let mutate: (() => void) | undefined;
        SchemaRegistry.register('dialogue', oldSchema.refine(() => { const callback = mutate; mutate = undefined; callback?.(); return true; }));
        try {
            const plan = await prepareJointModelRestore(context.scenes, context.flow, 'B', 0, context.target);
            mutate = () => Object.defineProperty((context.flow as unknown as { injectedCommands: object }).injectedCommands, 'version', { configurable: true, get: getter });
            expect(() => commitJointModelRestore(context.scenes, context.flow, plan)).toThrow(/ownership/);
            expect(context.scenes.currentSceneName).toBe('A'); expect(getter).not.toHaveBeenCalled();
        } finally { SchemaRegistry.register('dialogue', oldSchema); }
    });

    it('restores a legacy scene/index save with an empty queue without rendering during adoption', async () => {
        const context = await fixture(); context.flow.injectCommands([line('Old injected')]);
        const plan = await prepareJointModelRestore(context.scenes, context.flow, 'B', 1); const events = vi.spyOn(context.events, 'emit'); context.execute.mockClear();
        commitJointModelRestore(context.scenes, context.flow, plan);
        expect(context.scenes.currentSceneName).toBe('B'); expect(context.scenes.currentIndex).toBe(1); expect(context.flow.captureSaveContinuation().injectedCommands).toEqual([]);
        expect(context.flow.captureSaveContinuation().replay).toBeUndefined(); expect(events).not.toHaveBeenCalled(); expect(context.execute).not.toHaveBeenCalled();
        await context.flow.playNext(); expect(context.execute.mock.calls[0][0].text).toBe('B tail');
    });

    it('severs caller save aliases before async preparation and installs frozen detached legacy runtime data', async () => {
        const context = await fixture(); const plan = await prepareJointModelRestore(context.scenes, context.flow, 'B', 0, context.target);
        context.target.injectedCommands[0].text = 'caller changed'; context.target.replay!.command.text = 'caller changed';
        commitJointModelRestore(context.scenes, context.flow, plan);
        const saved = context.flow.captureSaveContinuation(); expect(saved.injectedCommands[0].text).toBe('Injected tail'); expect(saved.replay?.command.text).toBe('Restored visible');
        expect(Object.isFrozen(context.scenes.getCommandAt(0))).toBe(true); expect(Object.isFrozen(context.scripts.B[0])).toBe(false);
    });

    it('returns deferred diagnostics for discarded optional ancestry while adopting the valid primary', async () => {
        const context = await fixture();
        const malformed = { ...context.target, provenance: { version: 99 } } as unknown as FlowContinuation;
        const plan = await prepareJointModelRestore(context.scenes, context.flow, 'B', 0, malformed);
        const receipt = commitJointModelRestore(context.scenes, context.flow, plan);
        expect(receipt.diagnostics.some(reason => reason.includes('provenance'))).toBe(true); expect(Object.isFrozen(receipt.diagnostics)).toBe(true);
        expect(context.scenes.currentSceneName).toBe('B'); expect(context.flow.captureSaveContinuation().replay?.command.text).toBe('Restored visible');
    });

    it('keeps explicit legacy scene injection functional after adopting an immutable restored layout', async () => {
        const context = await fixture(); const plan = await prepareJointModelRestore(context.scenes, context.flow, 'B', 0, context.target);
        commitJointModelRestore(context.scenes, context.flow, plan);
        expect(() => context.scenes.injectCommands([line('Dynamic scene entry')])).not.toThrow();
        expect(context.scenes.getCommandAt(1)?.text).toBe('Dynamic scene entry');
        expect(context.flow.captureSaveContinuation().runtimeScript[1].kind).toBe('injected');
        context.execute.mockClear(); await context.flow.playNext(); await context.flow.playNext(); await context.flow.playNext();
        expect(context.execute.mock.calls.map(([command]) => command.text)).toEqual(['Restored visible', 'Injected tail', 'Dynamic scene entry']);
    });

    it('rejects a forged suspension waiter before preparation without running user code or adopting either model', async () => {
        const context = await fixture(); const before = context.flow.captureSaveContinuation(), presentation = context.flow.currentPresentationContext;
        const fake = vi.fn(() => { context.scenes.currentSceneName = 'Half adopted'; context.flow.reset(); });
        (context.flow as unknown as { suspensionWaiters: Set<() => void> }).suspensionWaiters.add(fake);
        await expect(prepareJointModelRestore(context.scenes, context.flow, 'B', 0, context.target)).rejects.toThrow(/Untrusted suspension waiter/);
        expect(fake).not.toHaveBeenCalled(); expect(context.scenes.currentSceneName).toBe('A'); expect(context.scenes.currentIndex).toBe(1);
        expect(context.flow.currentPresentationContext).toBe(presentation); expect(context.flow.captureSaveContinuation()).toEqual(before);
    });

});
