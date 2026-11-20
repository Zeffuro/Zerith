import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import type { BaseCommand, ExecutionContext } from '../../types';
import type { FlowContinuation } from '../flowContinuation';

import { BlockHandler } from '../../handlers/BlockHandler';
import { CallHandler } from '../../handlers/CallHandler';
import { ChoiceHandler } from '../../handlers/ChoiceHandler';
import { ForHandler } from '../../handlers/ForHandler';
import { WhileHandler } from '../../handlers/WhileHandler';
import { validateCommandBudgets } from '../../runtime/commandBudgets';
import { SchemaRegistry } from '../../schemas';
import { EventBus } from '../EventBus';
import { isBoundedContinuationJson, parseFlowContinuation } from '../flowContinuation';
import { FlowManager } from '../FlowManager';
import { SceneManager } from '../SceneManager';

vi.mock('../../handlers/choice/ChoiceRenderer', () => ({ ChoiceRenderer: class { create() {} destroy() {} setSelected() {} } }));
type Mutable<T> = T extends boolean | null | number | string | undefined ? T : { -readonly [K in keyof T]: Mutable<T[K]> };
const line = (text: string): BaseCommand => ({ lineId: 'shared', speaker: '', text, type: 'dialogue' });
async function fixture(scripts: Record<string, BaseCommand[]>, macros: Record<string, BaseCommand[]> = {}) {
    const events = new EventBus();
    const logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn() };
    const preload = vi.fn(async () => {});
    const scenes = new SceneManager({ assets: { preloadSceneAssets: preload }, events, logger });
    scenes.loadScenes(scripts);
    for (const [name, commands] of Object.entries(macros)) scenes.registerTemplate(name, commands);
    await scenes.jumpToScene('A');
    const flow = new FlowManager({ events, handlers: new Map(), logger: logger as never, scenes });
    const seen: { command: BaseCommand; context: ExecutionContext }[] = [];
    flow.registerHandlers([new CallHandler(logger as never, scenes, flow), new BlockHandler(flow), new ForHandler(flow),
        new WhileHandler(flow, logger as never, { has: () => false } as never, { get: () => true } as never),
        { autoNext: false, execute: (command, context) => { seen.push({ command, context: context! }); }, type: 'dialogue' },
        { autoNext: true, execute: async command => { await scenes.jumpToScene(String(command.to)); }, type: 'jump' },
        { autoNext: true, execute: () => {}, type: 'set' }]);
    return { events, flow, logger, preload, scenes, seen };
}
async function restore(context: Awaited<ReturnType<typeof fixture>>, saved: FlowContinuation, scene = 'A') {
    context.flow.stop();
    const prepared = await context.scenes.prepareSaveRestore(scene, 0, saved);
    context.scenes.commitSaveRestore(prepared); context.flow.restoreSaveContinuation(saved); context.flow.start(); await settle();
}
async function savedMacro() {
    const context = await fixture({ A: [{ name: 'outer', type: 'call' }, line('root')] }, { inner: [line('first'), line('tail')], outer: [{ name: 'inner', type: 'call' }, line('outer tail')] });
    context.flow.start(); await settle();
    const saved = context.flow.captureSaveContinuation();
    expect(saved.provenance).toBeDefined();
    return { ...context, saved };
}
async function settle() { for (let index = 0; index < 60; index++) await Promise.resolve(); }

describe('optional validated runtime provenance sidecar', () => {
    it('restores exact nested macro units, paths and invocation ancestry despite shared line IDs', async () => {
        const context = await savedMacro();
        const fingerprint = context.saved.sourceFingerprint;
        await restore(context, context.saved);
        expect(context.seen.at(-1)?.context.provenance.origin).toEqual({ address: { path: [0], unit: { kind: 'macro', name: 'inner' } }, kind: 'authored' });
        expect(context.seen.at(-1)?.context.provenance.frames.map(frame => frame.macro)).toEqual(['outer', 'inner']);
        await context.flow.playNext();
        expect(context.seen.at(-1)?.context.provenance.origin).toMatchObject({ address: { path: [1], unit: { name: 'inner' } } });
        expect(context.flow.captureSaveContinuation().sourceFingerprint).toBe(fingerprint);
    });

    it('retains scene-A callsite identity for macro tails queued across a jump to B', async () => {
        const context = await fixture({ A: [{ name: 'route', type: 'call' }], B: [line('B root')] }, { route: [{ to: 'B', type: 'jump' }, line('A tail'), line('A later')] });
        context.flow.start(); await settle();
        const saved = context.flow.captureSaveContinuation();
        expect(saved.provenance?.units.map(entry => entry.unit)).toContainEqual({ kind: 'scene', name: 'A' });
        await restore(context, saved, 'B');
        expect(context.seen.at(-1)?.context).toMatchObject({ executionScene: 'B', provenance: { origin: { address: { path: [1], unit: { kind: 'macro', name: 'route' } } } } });
        expect(context.seen.at(-1)?.context.provenance.frames[0].callsite?.unit).toEqual({ kind: 'scene', name: 'A' });
    });

    it('restores a pending macro choice and attributes its selected nested macro to the exact option path', async () => {
        vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 0; });
        try {
            const context = await fixture({ A: [{ name: 'outer', type: 'call' }] }, { inner: [line('selected')], outer: [{ options: [{ label: 'No' }, { commands: [{ name: 'inner', type: 'call' }], label: 'Yes' }], type: 'choice' }] });
            context.flow.registerHandler(new ChoiceHandler({} as never, context.events, context.flow));
            context.flow.start(); await settle();
            const saved = context.flow.captureSaveContinuation(); expect(saved.provenance?.replay).toBeDefined();
            await restore(context, saved);
            context.events.emit('input:choose', 1); await settle();
            expect(context.seen[0].context.provenance.frames.map(frame => frame.macro)).toEqual(['outer', 'inner']);
            expect(context.seen[0].context.provenance.frames[1].callsite).toEqual({ path: [0, 'options', 1, 'commands', 0], unit: { kind: 'macro', name: 'outer' } });
            expect(context.seen[0].context.provenance.origin).toEqual({ address: { path: [0], unit: { kind: 'macro', name: 'inner' } }, kind: 'authored' });
            expect(context.flow.captureSaveContinuation().provenance).toBeDefined();
        } finally { vi.unstubAllGlobals(); }
    });

    it('retains unknown runtime injections and never guesses an opaque plugin child source', async () => {
        const context = await fixture({ A: [{ payload: { commands: [line('opaque')] }, type: 'plugin.opaque' }, line('root')] });
        context.scenes.injectCommands([line('injected')]);
        context.flow.start(); await settle();
        const saved = context.flow.captureSaveContinuation();
        expect(saved.provenance?.runtime[0]).toMatchObject({ origin: { kind: 'unknown' } });
        await restore(context, saved);
        expect(context.seen.at(-1)?.command.text).toBe('injected');
        expect(context.seen.at(-1)?.context.provenance.origin.kind).toBe('unknown');
    });

    it('discards only metadata when extra scene A changes during asynchronous B restoration', async () => {
        const context = await fixture({ A: [{ name: 'route', type: 'call' }], B: [line('B root')] }, { route: [{ to: 'B', type: 'jump' }, line('tail')] });
        context.flow.start(); await settle();
        const saved = context.flow.captureSaveContinuation();
        context.flow.stop();
        let release!: () => void;
        context.preload.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve; }));
        const pending = context.scenes.prepareSaveRestore('B', 0, saved);
        context.scenes.addScene('A', [{ name: 'other', type: 'call' }]); release();
        const prepared = await pending;
        expect(prepared.provenance).toBeUndefined();
        expect(context.scenes.isPreparedRestoreCurrent(prepared)).toBe(true);
        context.scenes.commitSaveRestore(prepared); context.flow.restoreSaveContinuation(saved); context.flow.start(); await settle();
        expect(context.seen.at(-1)?.command.text).toBe('tail');
        expect(context.seen.at(-1)?.context.provenance.origin.kind).toBe('unknown');
        expect(context.logger.warn).toHaveBeenCalledWith(expect.stringContaining('provenance'));
    });

    it.each(['path', 'call', 'frame', 'alignment', 'identity', 'iteration'] as const)('rejects a forged %s sidecar without rejecting the valid primary continuation', async change => {
        const context = await savedMacro();
        const saved = structuredClone(context.saved) as Mutable<FlowContinuation>;
        const metadata = saved.provenance!;
        if (change === 'path' && metadata.replay?.origin.kind === 'authored') metadata.replay.origin.address.path = [999];
        if (change === 'call') metadata.replay!.frames[0].macro = 'inner';
        if (change === 'frame') metadata.replay!.frames[1].id = metadata.replay!.frames[0].id;
        if (change === 'alignment') metadata.injected.pop();
        if (change === 'identity') metadata.units[0].identity += ' '; 
        if (change === 'iteration') metadata.replay!.iterations = [{ index: 2, owner: { path: [0], unit: { kind: 'scene', name: 'A' } } }];
        expect(parseFlowContinuation(saved)).toBeDefined();
        await restore(context, saved);
        expect(context.seen.at(-1)?.command.text).toBe('first');
        expect(context.seen.at(-1)?.context.provenance.origin.kind).toBe('unknown');
    });

    it('drops cyclic and accessor metadata without evaluating its accessor', async () => {
        const { saved } = await savedMacro();
        const cyclic: Record<string, unknown> = {}; cyclic.self = cyclic;
        const warn = vi.fn();
        expect(parseFlowContinuation({ ...saved, provenance: cyclic }, warn)?.provenance).toBeUndefined();
        const getter = vi.fn(() => { throw new Error('must not read'); });
        const withGetter = { ...saved }; Object.defineProperty(withGetter, 'provenance', { enumerable: true, get: getter });
        expect(parseFlowContinuation(withGetter, warn)).toBeDefined();
        expect(getter).not.toHaveBeenCalled(); expect(warn).toHaveBeenCalledTimes(2);
    });

    it('applies the aggregate byte limit before sidecar adoption while preserving a valid primary', () => {
        const primary = { injectedCommands: [{ payload: 'x'.repeat(3 * 1024 * 1024), type: 'plugin.blob' }], nextIndex: 0, runtimeScript: [], sourceFingerprint: 'primary' };
        expect(parseFlowContinuation(primary)).toBeDefined();
        const warn = vi.fn();
        const saved = parseFlowContinuation({ ...primary, provenance: { identity: 'y'.repeat(2 * 1024 * 1024) } }, warn);
        expect(saved?.injectedCommands[0].payload).toBe(primary.injectedCommands[0].payload);
        expect(saved?.provenance).toBeUndefined(); expect(warn).toHaveBeenCalledWith(expect.stringContaining('combined'));
    });

    it('bounds source-validation loop work without running the loop or invalidating the primary save', async () => {
        const context = await fixture({ A: [{ name: 'route', type: 'call' }, ...Array.from({ length: 4 }, () => ({ from: 0, to: 49_999, type: 'for' }))], B: [] },
            { route: [{ to: 'B', type: 'jump' }, line('held')] });
        context.flow.start(); await settle();
        const saved = context.flow.captureSaveContinuation();
        expect(saved.provenance).toBeUndefined();
        expect(parseFlowContinuation(saved)).toBeDefined();
        expect(context.seen.map(entry => entry.command.text)).toEqual(['held']);
    });

    it.each(['for', 'while'] as const)('retains %s generated controls and iteration occurrences across presentation restore', async type => {
        const command: BaseCommand = type === 'for' ? { body: [line('body')], from: 0.1, step: 0.1, to: 0.3, type } : { body: [line('body')], key: 'flag', maxIterations: 2, type };
        const context = await fixture({ A: [command] }); context.flow.start(); await settle();
        const saved = context.flow.captureSaveContinuation(); expect(saved.provenance).toBeDefined();
        await restore(context, saved);
        expect(context.seen.at(-1)?.context.provenance.iterations[0].index).toBe(0);
        await context.flow.playNext();
        expect(context.seen.at(-1)?.context.provenance.iterations[0].index).toBe(1);
    });
    it('remaps imported invocation IDs without trusting the saved occurrence counter', async () => {
        const context = await savedMacro();
        const saved = structuredClone(context.saved) as Mutable<FlowContinuation>;
        const before = context.seen[0].context.occurrence;
        saved.provenance!.occurrence = Number.MAX_SAFE_INTEGER;
        await restore(context, saved);
        const current = context.seen.at(-1)!.context;
        expect(current.provenance.origin.kind).toBe('authored');
        expect(current.occurrence).toBeGreaterThan(before);
        expect(current.occurrence).toBeLessThan(before + 10);
        expect(current.provenance.frames[0].id).toBeGreaterThan(before);
        expect(Number.isSafeInteger(current.occurrence)).toBe(true);
        expect(context.flow.captureSaveContinuation().provenance).toBeDefined();
    });

    it('preserves macro loop invocation bindings after frame IDs are remapped', async () => {
        const context = await fixture({ A: [{ name: 'loop', type: 'call' }] }, { loop: [{ body: [line('body')], from: 0, to: 1, type: 'for' }] });
        context.flow.start(); await settle();
        const saved = context.flow.captureSaveContinuation();
        expect(saved.provenance).toBeDefined();
        await restore(context, saved);
        const current = context.seen.at(-1)!.context.provenance;
        expect(current.iterations[0].frame).toBe(current.frames[0].id);
        await context.flow.playNext();
        expect(context.seen.at(-1)!.context.provenance.iterations[0].index).toBe(1);
        expect(context.flow.captureSaveContinuation().provenance).toBeDefined();
    });

    it('does not let a throwing optional diagnostic invalidate the primary continuation', async () => {
        const { saved } = await savedMacro();
        const parsed = parseFlowContinuation({ ...saved, provenance: { version: 99 } }, () => { throw new Error('logger unavailable'); });
        expect(parsed?.injectedCommands).toEqual(saved.injectedCommands);
        expect(parsed?.provenance).toBeUndefined();
    });

    it('never evaluates an accessor while looking up an extra authored unit', async () => {
        const context = await fixture({ A: [] });
        const getter = vi.fn(() => [line('must not execute')]);
        const scripts = { A: [] };
        Object.defineProperty(scripts, 'extra', { enumerable: true, get: getter });
        context.scenes.loadScenes(scripts);
        expect(context.scenes.readAuthoredUnit({ kind: 'scene', name: 'extra' })).toBeUndefined();
        expect(getter).not.toHaveBeenCalled();
    });

    it.each(['depth', 'nodes', 'commands'] as const)('enforces the combined %s budget instead of validating optional components independently', kind => {
        let payload: unknown;
        if (kind === 'depth') {
            payload = {};
            for (let index = 0; index < 65; index++) payload = { child: payload };
        } else if (kind === 'nodes') payload = Array.from({ length: 200_001 }, () => false);
        else payload = Array.from({ length: 50_001 }, () => ({ type: 'plugin.small' }));
        expect(isBoundedContinuationJson(payload)).toBe(kind === 'commands');
        if (kind === 'commands') expect(validateCommandBudgets(payload as import('../../types').BaseCommand[])).toBeUndefined();
        const primary = { injectedCommands: [], nextIndex: 0, runtimeScript: [], sourceFingerprint: 'valid' };
        const warn = vi.fn();
        const saved = parseFlowContinuation({ ...primary, provenance: payload }, warn);
        expect(saved).toEqual(primary);
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('combined'));
    });

    it('rejects a metadata path that traverses a plugin field even when the leaf command matches', async () => {
        const context = await fixture({ A: [{ name: 'macro', type: 'call' }] }, { macro: [line('same'), { commands: [line('same')], type: 'plugin.opaque' }] });
        context.flow.start(); await settle();
        const saved = context.flow.captureSaveContinuation() as Mutable<FlowContinuation>;
        expect(saved.provenance?.replay?.origin.kind).toBe('authored');
        if (saved.provenance!.replay!.origin.kind === 'authored') saved.provenance!.replay!.origin.address.path = [1, 'commands', 0];
        await restore(context, saved);
        expect(context.seen.at(-1)?.command.text).toBe('same');
        expect(context.seen.at(-1)?.context.provenance.origin.kind).toBe('unknown');
    });

    it.each(['frame', 'control'] as const)('rejects forged %s definitions on shared macro loop occurrences', async change => {
        const context = await fixture({ A: [{ name: 'macro', type: 'call' }] }, { macro: [{ body: [line('body')], from: 0, to: 2, type: 'for' }] });
        context.flow.start(); await settle();
        const saved = context.flow.captureSaveContinuation() as Mutable<FlowContinuation>;
        expect(saved.provenance).toBeDefined();
        const generated = saved.provenance!.injected.findIndex(entry => entry.origin.kind === 'generated');
        expect(generated).toBeGreaterThanOrEqual(0);
        if (change === 'control') saved.provenance!.injected[generated].iterations[0].value = 999;
        else delete saved.provenance!.injected[generated].frames[0].callsite;
        await restore(context, saved);
        expect(context.seen.at(-1)?.command.text).toBe('body');
        expect(context.seen.at(-1)?.context.provenance.origin.kind).toBe('unknown');
    });

    it.each(['loop', 'proxy'] as const)('isolates throwing optional %s validation from the valid primary save', async kind => {
        const { saved } = await savedMacro();
        const provenance = kind === 'loop' ? { step: 0, type: 'for' } : new Proxy({}, { getPrototypeOf() { throw new Error('unreadable optional object'); } });
        const warn = vi.fn();
        const parsed = parseFlowContinuation({ ...saved, provenance }, warn);
        expect(parsed?.injectedCommands).toEqual(saved.injectedCommands);
        expect(parsed?.provenance).toBeUndefined();
        expect(warn).toHaveBeenCalledTimes(1);
    });

    it('freshly validates extra-unit schemas even when a refinement changes without a registry revision', async () => {
        let allowed = true;
        SchemaRegistry.register('plugin.extraSource', z.object({ type: z.literal('plugin.extraSource') }).refine(() => allowed));
        try {
            const context = await fixture({ A: [{ type: 'plugin.extraSource' }, { name: 'route', type: 'call' }], B: [line('B root')] },
                { route: [{ to: 'B', type: 'jump' }, line('tail')] });
            context.flow.start(); await settle();
            const saved = context.flow.captureSaveContinuation();
            expect(saved.provenance).toBeDefined();
            const revision = SchemaRegistry.revision;
            allowed = false;
            expect(SchemaRegistry.revision).toBe(revision);
            await restore(context, saved, 'B');
            expect(context.seen.at(-1)?.command.text).toBe('tail');
            expect(context.seen.at(-1)?.context.provenance.origin.kind).toBe('unknown');
            expect(context.logger.warn).toHaveBeenCalledWith(expect.stringContaining('provenance'));
        } finally { Reflect.deleteProperty(SchemaRegistry.schemas, 'plugin.extraSource'); }
    });

    it('distinguishes repeated loop owners in recursive invocations of the same macro', async () => {
        const context = await fixture({ A: [{ name: 'recur', type: 'call' }] }, { recur: [{ body: [line('body'), { name: 'recur', type: 'call' }], from: 0, to: 0, type: 'for' }] });
        context.flow.start(); await settle();
        await context.flow.playNext(); await settle();
        const saved = context.flow.captureSaveContinuation();
        expect(saved.provenance).toBeDefined();
        await restore(context, saved);
        const current = context.seen.at(-1)!.context.provenance;
        expect(current.frames.map(frame => frame.macro)).toEqual(['recur', 'recur']);
        expect(current.iterations.map(iteration => iteration.frame)).toEqual(current.frames.map(frame => frame.id));
        expect(new Set(current.iterations.map(iteration => iteration.frame)).size).toBe(2);
        expect(context.flow.captureSaveContinuation().provenance).toBeDefined();
    });

    it('refuses original-root markers on injected runtime entries without rejecting primary playback', async () => {
        const context = await fixture({ A: [line('root')] });
        context.scenes.injectCommands([line('injected')]);
        context.flow.start(); await settle();
        const saved = context.flow.captureSaveContinuation() as Mutable<FlowContinuation>;
        expect(saved.provenance).toBeDefined();
        saved.provenance!.runtime[0] = 'original';
        const warn = vi.fn();
        expect(parseFlowContinuation(saved, warn)?.provenance).toBeUndefined();
        await restore(context, saved);
        expect(context.seen.at(-1)?.command.text).toBe('injected');
        expect(context.seen.at(-1)?.context.provenance.origin.kind).toBe('unknown');
        expect(warn).toHaveBeenCalledTimes(1);
    });

    it('retires current-scene source proofs when a refinement mutates live source during capture', async () => {
        let mutate: (() => void) | undefined;
        SchemaRegistry.register('plugin.captureMutation', z.object({ type: z.literal('plugin.captureMutation') }).refine(() => { mutate?.(); return true; }));
        try {
            const root = line('before');
            const context = await fixture({ A: [{ name: 'macro', type: 'call' }, root] }, { macro: [line('held'), { type: 'plugin.captureMutation' }] });
            context.flow.start(); await settle();
            mutate = () => { root.text = 'after'; };
            expect(() => context.flow.captureSaveContinuation()).toThrow(/content.*changed/);
            expect(context.logger.warn).toHaveBeenCalledWith(expect.stringContaining('source changed'));
        } finally { Reflect.deleteProperty(SchemaRegistry.schemas, 'plugin.captureMutation'); }
    });

    it.each(['register', 'replace'] as const)('retires capture when optional source validation can %s an unused template', async action => {
        let validations = 0;
        let mutate: (() => void) | undefined;
        SchemaRegistry.register('plugin.unusedMutation', z.object({ type: z.literal('plugin.unusedMutation') }).refine(() => {
            if (++validations === 2) mutate?.();
            return true;
        }));
        try {
            const context = await fixture({ A: [{ name: 'macro', type: 'call' }] }, { macro: [line('held'), { type: 'plugin.unusedMutation' }], unused: [line('before')] });
            context.flow.start(); await settle();
            validations = 0;
            mutate = () => context.scenes.registerTemplate(action === 'register' ? 'new-unused' : 'unused', [line('after')]);
            expect(() => context.flow.captureSaveContinuation()).toThrow(/content.*changed/);
            expect(validations).toBe(3);
        } finally { Reflect.deleteProperty(SchemaRegistry.schemas, 'plugin.unusedMutation'); }
    });

    it.each(['runtime', 'cursor', 'accessor', 'queue'] as const)('retires capture on optional-phase %s content changes without reading new accessors', async target => {
        let validations = 0;
        let mutate: (() => void) | undefined;
        SchemaRegistry.register('plugin.finalContent', z.object({ type: z.literal('plugin.finalContent') }).refine(() => {
            if (++validations === 2) mutate?.();
            return true;
        }));
        try {
            const unused = line('before');
            const context = await fixture({ A: [{ name: 'macro', type: 'call' }] }, { macro: [line('held'), { type: 'plugin.finalContent' }], unused: [unused] });
            context.flow.start(); await settle(); validations = 0;
            const external = { payload: 'before', type: 'plugin.externalQueue' };
            if (target === 'queue') context.flow.injectCommands([external]);
            const getter = vi.fn(() => { throw new Error('must not evaluate'); });
            mutate = () => {
                switch (target) {
                    case 'cursor': {
                        context.scenes.currentIndex++;
                        break;
                    }
                    case 'queue': {
                        external.payload = 'after';
                        break;
                    }
                    case 'runtime': {
                        context.scenes.injectCommands([line('inserted')]);
                        break;
                    }
                    default: {
                        Object.defineProperty(unused, 'text', { enumerable: true, get: getter });
                    }
                }
            };
            expect(() => context.flow.captureSaveContinuation()).toThrow(/content.*changed/);
            expect(getter).not.toHaveBeenCalled();
            expect(validations).toBe(3);
        } finally { Reflect.deleteProperty(SchemaRegistry.schemas, 'plugin.finalContent'); }
    });

    it('keeps a current primary B save when optional-phase mutation affects only extra scene A', async () => {
        let validations = 0;
        let mutate: (() => void) | undefined;
        SchemaRegistry.register('plugin.extraCapture', z.object({ type: z.literal('plugin.extraCapture') }).refine(() => {
            if (++validations === 2) mutate?.();
            return true;
        }));
        try {
            const context = await fixture({ A: [{ name: 'route', type: 'call' }], B: [line('B root')] },
                { route: [{ to: 'B', type: 'jump' }, line('held'), { type: 'plugin.extraCapture' }] });
            context.flow.start(); await settle(); validations = 0;
            mutate = () => context.scenes.addScene('A', [{ name: 'different', type: 'call' }]);
            const saved = context.flow.captureSaveContinuation();
            expect(saved.provenance).toBeUndefined();
            expect(saved.sourceFingerprint).toBe(context.scenes.captureSceneContinuation().sourceFingerprint);
            expect(context.scenes.isSceneContinuationCurrent('B', saved)).toBe(true);
            expect(saved.replay?.command.text).toBe('held');
        } finally { Reflect.deleteProperty(SchemaRegistry.schemas, 'plugin.extraCapture'); }
    });

    it('skips new provenance callbacks when a custom source reader lacks the content-proof capability', async () => {
        const context = await savedMacro();
        Object.defineProperty(context.scenes, 'isSceneContinuationCurrent', { value: undefined });
        const reader = vi.spyOn(context.scenes, 'readAuthoredUnit');
        const origins = vi.spyOn(context.scenes, 'captureSceneProvenance');
        const primary = { ...context.saved }; delete primary.provenance;
        expect(context.flow.captureSaveContinuation()).toEqual(primary);
        expect(reader).not.toHaveBeenCalled();
        expect(origins).not.toHaveBeenCalled();
    });

    it('preserves legacy custom-manager primary capture without provenance APIs', () => {
        const scene = { nextIndex: 0, runtimeScript: [{ command: line('custom'), kind: 'original' as const, originalIndex: 0 }], sourceFingerprint: 'custom-primary' };
        const scenes = { captureSceneContinuation: () => scene, currentIndex: 0, currentSceneName: 'custom' };
        const flow = new FlowManager({ events: new EventBus(), handlers: new Map(), logger: { error: vi.fn(), warn: vi.fn() } as never, scenes: scenes as never });
        expect(flow.captureSaveContinuation()).toEqual({ ...scene, injectedCommands: [] });
    });

});
