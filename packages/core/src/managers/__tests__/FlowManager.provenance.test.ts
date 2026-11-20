import { afterEach, describe, expect, it, vi } from 'vitest';

import type { BaseCommand, ExecutionContext } from '../../types';

import { BlockHandler } from '../../handlers/BlockHandler';
import { CallHandler } from '../../handlers/CallHandler';
import { ChoiceHandler } from '../../handlers/ChoiceHandler';
import { ForHandler } from '../../handlers/ForHandler';
import { IfHandler } from '../../handlers/IfHandler';
import { SceneChangeHandler } from '../../handlers/SceneChangeHandler';
import { WhileHandler } from '../../handlers/WhileHandler';
import { EventBus } from '../EventBus';
import { FlowManager } from '../FlowManager';
import { SceneManager } from '../SceneManager';

vi.mock('../../handlers/choice/ChoiceRenderer', () => ({ ChoiceRenderer: class { create() {} destroy() {} setSelected() {} } }));

const line = (text: string): BaseCommand => ({ lineId: 'shared', speaker: '', text, type: 'dialogue' });
async function fixture(scenesInput: Record<string, BaseCommand[]>, macros: Record<string, BaseCommand[]> = {}, hold = false) {
    const events = new EventBus();
    const logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn() };
    const scenes = new SceneManager({ assets: { preloadSceneAssets: async () => {} }, events, logger });
    scenes.loadScenes(scenesInput);
    for (const [name, script] of Object.entries(macros)) scenes.registerTemplate(name, script);
    await scenes.jumpToScene('A');
    const flow = new FlowManager({ events, handlers: new Map(), logger: logger as never, scenes });
    const entries: { command: BaseCommand; context: ExecutionContext }[] = [];
    const record = (command: BaseCommand, context?: ExecutionContext) => { entries.push({ command, context: context! }); };
    flow.registerHandlers([
        new CallHandler(logger as never, scenes, flow), new BlockHandler(flow), new ForHandler(flow),
        new IfHandler(flow, { has: () => false } as never, { get: () => true } as never),
        new WhileHandler(flow, logger as never, { has: () => false } as never, { get: () => true } as never),
        { autoNext: !hold, execute: record, type: 'dialogue' }, { autoNext: true, execute: record, type: 'set' },
        { autoNext: true, execute: async command => { await scenes.jumpToScene(String(command.to)); }, type: 'jump' },
    ]);
    return { entries, events, flow, logger, scenes };
}
async function settle() { for (let index = 0; index < 60; index++) await Promise.resolve(); }
afterEach(() => { vi.unstubAllGlobals(); });

describe('immutable runtime execution provenance', () => {
    it('tracks nested known child paths and distinct macro invocation frames without using shared IDs', async () => {
        const macro = [{ commands: [{ key: 'flag', onTrue: [line('nested')], type: 'if' }], type: 'block' }];
        const context = await fixture({ A: [{ name: 'one', type: 'call' }, { name: 'two', type: 'call' }] }, { one: macro, two: macro });
        context.flow.start(); await settle();
        expect(context.entries.map(entry => entry.context.provenance.origin)).toEqual(['one', 'two'].map(name => ({ address: { path: [0, 'commands', 0, 'onTrue', 0], unit: { kind: 'macro', name } }, kind: 'authored' })));
        const [first, second] = context.entries.map(entry => entry.context);
        expect(first.provenance.frames[0].id).not.toBe(second.provenance.frames[0].id);
        expect(first.provenance.frames[0].callsite).toEqual({ path: [0], unit: { kind: 'scene', name: 'A' } });
        expect(Object.isFrozen(first.provenance.origin)).toBe(true);
        expect(Object.isFrozen(first.provenance.frames)).toBe(true);
    });

    it('keeps queued macro A authorship while its jump changes the execution scene to B', async () => {
        const context = await fixture({ A: [{ name: 'route', type: 'call' }], B: [line('B root')] }, { route: [{ to: 'B', type: 'jump' }, line('A tail')] });
        context.flow.start(); await settle();
        expect(context.entries.map(entry => entry.command.text)).toEqual(['A tail', 'B root']);
        expect(context.entries[0].context).toMatchObject({ executionScene: 'B', provenance: { origin: { address: { path: [1], unit: { kind: 'macro', name: 'route' } }, kind: 'authored' } } });
        expect(context.entries[1].context.provenance.origin).toEqual({ address: { path: [0], unit: { kind: 'scene', name: 'B' } }, kind: 'authored' });
    });

    it('distinguishes reused for body occurrences and generated iterator assignments without changing authored objects', async () => {
        const body = line('body');
        const script = [{ body: [body], from: 2, iterator: 'i', to: 3, type: 'for' }];
        const original = JSON.stringify(script);
        const context = await fixture({ A: script });
        context.flow.start(); await settle();
        const dialogues = context.entries.filter(entry => entry.command.type === 'dialogue');
        expect(dialogues[0].command).toBe(body); expect(dialogues[1].command).toBe(body);
        expect(dialogues.map(entry => entry.context.provenance.iterations.at(-1)?.value)).toEqual([2, 3]);
        expect(new Set(dialogues.map(entry => entry.context.occurrence)).size).toBe(2);
        expect(dialogues[0].context.provenance.origin).toEqual({ address: { path: [0, 'body', 0], unit: { kind: 'scene', name: 'A' } }, kind: 'authored' });
        expect(context.entries[0].context.provenance.origin).toMatchObject({ kind: 'generated', owner: { path: [0] }, reason: 'for-iterator' });
        expect(JSON.stringify(script)).toBe(original);
    });

    it('labels decremented while controls as generated and retains the authored body address for each iteration', async () => {
        const context = await fixture({ A: [{ body: [line('body')], key: 'flag', maxIterations: 2, type: 'while' }] });
        const controls: ExecutionContext[] = [];
        context.events.on('flow:execution', execution => { if (execution.provenance.origin.kind === 'generated') controls.push(execution); });
        context.flow.start(); await settle();
        expect(context.entries.map(entry => entry.context.provenance.iterations.at(-1)?.index)).toEqual([0, 1]);
        expect(context.entries[1].context.provenance.origin).toMatchObject({ address: { path: [0, 'body', 0] }, kind: 'authored' });
        expect(controls[0].provenance.origin).toMatchObject({ kind: 'generated', owner: { path: [0] }, reason: 'while-continuation' });
    });

    it('fences a reset performed by an execution entry listener before handler dispatch', async () => {
        const context = await fixture({ A: [line('cancelled')] });
        context.events.on('flow:execution', () => { context.flow.stop(); });
        context.flow.start(); await settle();
        expect(context.entries).toEqual([]);
    });

    it('snapshots supplied queue metadata so later mutation cannot retarget an occurrence', async () => {
        const context = await fixture({ A: [line('owner')] }, {}, true);
        context.flow.start(); await settle();
        const mutable = { frames: [], iterations: [], origin: { address: { path: [5], unit: { kind: 'macro' as const, name: 'original' } }, kind: 'authored' as const } };
        context.flow.injectCommands([line('child')], { entries: [mutable], owner: context.entries[0].context });
        mutable.origin.address.unit.name = 'retargeted'; mutable.origin.address.path[0] = 9;
        await context.flow.playNext();
        const execution = context.entries.at(-1)!.context;
        expect(execution.provenance.origin).toEqual({ address: { path: [5], unit: { kind: 'macro', name: 'original' } }, kind: 'authored' });
        expect(Object.isFrozen(execution.provenance.origin.kind === 'authored' && execution.provenance.origin.address.path)).toBe(true);
    });

    it('samples the execution scene after a suspension and refreshes a navigation-retired entry attempt', async () => {
        const context = await fixture({ A: [], B: [] });
        const release = context.flow.acquireSuspension();
        const pending = context.flow.runCommand(line('delayed'));
        await context.scenes.jumpToScene('B');
        release(); await pending;
        expect(context.entries[0].context.executionScene).toBe('B');
        let moved = false;
        context.events.on('flow:execution', () => {
            if (moved) return;
            moved = true;
            const resume = context.flow.acquireSuspension();
            void context.scenes.jumpToScene('A').then(resume);
        });
        await context.flow.runCommand(line('navigated'));
        expect(context.entries[1].context.executionScene).toBe('A');
    });

    it.each(['scene', 'type'] as const)('stops a bounded unstable %s listener without dispatching or leaking the queue', async change => {
        const context = await fixture({ A: [line('unstable'), line('must not escape')] });
        let attempts = 0;
        context.events.on('flow:execution', () => {
            attempts++;
            if (change === 'scene') context.scenes.currentSceneName = context.scenes.currentSceneName === 'A' ? 'B' : 'A';
            else {
                const command = context.scenes.getCommandAt(0)!;
                command.type = command.type === 'dialogue' ? 'set' : 'dialogue';
            }
        });
        context.flow.start(); await settle();
        expect(attempts).toBe(change === 'scene' ? 16 : 1);
        expect(context.entries).toEqual([]);
        expect(context.flow.isStarted).toBe(false);
        expect(context.logger.error).toHaveBeenCalledWith(expect.stringContaining('check flow:execution listeners'));
        await context.flow.playNext();
        expect(context.entries).toEqual([]);
    });

    it('stops a one-time presentation type mutation before handlers or queued tails can escape', async () => {
        const command = { options: [{ label: 'Pick' }], speaker: '', text: 'Original', type: 'dialogue' };
        const context = await fixture({ A: [command, line('must not escape')] }, {}, true);
        const choice = vi.fn();
        context.flow.registerHandler({ autoNext: false, execute: choice, type: 'choice' });
        let mutated = false;
        context.events.on('flow:execution', () => {
            if (mutated) return;
            mutated = true;
            command.type = 'choice';
        });
        context.flow.start(); await settle();
        expect(context.entries).toEqual([]);
        expect(choice).not.toHaveBeenCalled();
        expect(context.flow.isStarted).toBe(false);
        expect(context.flow.currentInteraction).toBeUndefined();
        expect(context.flow.currentPresentationContext).toBeUndefined();
        expect(context.flow.captureSaveContinuation().replay).toBeUndefined();
        expect(context.logger.error).toHaveBeenCalledWith(expect.stringContaining('command type changed before dispatch'));
        await context.flow.playNext();
        expect(context.entries).toEqual([]);
    });

    it('does not invent plugin, direct-command, or SceneManager-injected source paths', async () => {
        const context = await fixture({ A: [{ opaque: { commands: [line('not authored child')] }, type: 'plugin.external' }] });
        context.flow.registerHandler({ autoNext: true, execute: () => { context.flow.injectCommands([line('plugin child')]); }, type: 'plugin.external' });
        context.flow.start(); await settle();
        expect(context.entries[0].context.provenance.origin).toEqual({ kind: 'unknown', reason: 'external-injection' });
        await context.flow.runCommand(line('direct'));
        expect(context.entries.at(-1)!.context.provenance.origin).toEqual({ kind: 'unknown', reason: 'direct-command' });
        context.scenes.injectCommands([line('runtime injection')]); await context.flow.playNext();
        expect(context.entries.at(-1)!.context.provenance.origin).toEqual({ kind: 'unknown', reason: 'runtime-injection' });
    });

    it('drops over-budget metadata while executing the original command unchanged', async () => {
        const context = await fixture({ A: [line('owner')] }, {}, true);
        context.flow.start(); await settle();
        const owner = context.entries[0].context;
        context.flow.injectCommands([line('child')], { entries: [{ frames: Array.from({ length: 65 }, (_, id) => ({ id, macro: 'many' })), iterations: [], origin: owner.provenance.origin }], owner });
        await context.flow.playNext();
        expect(context.entries.at(-1)?.command.text).toBe('child');
        expect(context.entries.at(-1)?.context.provenance.origin).toEqual({ kind: 'unknown', reason: 'provenance-limit' });
    });

    it('keeps nested macro frame ancestry separate from queue return mechanics', async () => {
        const context = await fixture({ A: [{ name: 'outer', type: 'call' }] }, { inner: [line('inner')], outer: [{ name: 'inner', type: 'call' }, line('outer tail')] });
        context.flow.start(); await settle();
        expect(context.entries.map(entry => entry.command.text)).toEqual(['inner', 'outer tail']);
        expect(context.entries[0].context.provenance.frames.map(frame => frame.macro)).toEqual(['outer', 'inner']);
        expect(context.entries[1].context.provenance.frames.map(frame => frame.macro)).toEqual(['outer']);
    });

    it('does not leak choice children after a choice-selected listener resets the execution generation', async () => {
        vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 0; });
        const context = await fixture({ A: [{ options: [{ commands: [line('stale')], label: 'Pick' }], type: 'choice' }] });
        context.flow.registerHandler(new ChoiceHandler({} as never, context.events, context.flow));
        context.events.on('choice:shown', () => context.events.emit('input:choose', 0));
        context.events.on('choice:selected', () => { context.flow.stop(); context.flow.start(); });
        context.flow.start(); await settle(); await context.flow.playNext();
        expect(context.entries).toEqual([]);
    });

    it('captures the selected option path and macro callsite in the asynchronous choice closure', async () => {
        vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 0; });
        const context = await fixture({ A: [{ options: [{ label: 'No' }, { commands: [{ name: 'selected', type: 'call' }], label: 'Yes' }], type: 'choice' }] }, { selected: [line('chosen')] });
        context.flow.registerHandler(new ChoiceHandler({} as never, context.events, context.flow));
        context.events.on('choice:shown', () => context.events.emit('input:choose', 1));
        context.flow.start(); await settle();
        expect(context.entries[0].context.provenance.frames[0].callsite).toEqual({ path: [0, 'options', 1, 'commands', 0], unit: { kind: 'scene', name: 'A' } });
        expect(context.entries[0].context.provenance.origin).toEqual({ address: { path: [0], unit: { kind: 'macro', name: 'selected' } }, kind: 'authored' });
    });

    it('keeps save packets and fingerprints provenance-free, restores verified roots, and marks restored macro tail unknown', async () => {
        const context = await fixture({ A: [{ name: 'route', type: 'call' }, line('root')] }, { route: [line('first'), line('tail')] }, true);
        context.flow.start(); await settle();
        expect(context.flow.currentPresentationContext).toBe(context.entries[0].context);
        vi.spyOn(context.scenes, 'readAuthoredUnit').mockImplementation(() => {});
        const saved = context.flow.captureSaveContinuation();
        expect(JSON.stringify(saved)).not.toContain('provenance');
        const fingerprint = saved.sourceFingerprint;
        context.flow.stop();
        const prepared = await context.scenes.prepareSaveRestore('A', 0, saved);
        context.scenes.commitSaveRestore(prepared); context.flow.restoreSaveContinuation(saved); context.flow.start(); await settle();
        expect(context.entries.at(-1)?.context.provenance.origin).toEqual({ kind: 'unknown', reason: 'continuation-restore' });
        await context.flow.playNext();
        expect(context.entries.at(-1)?.context.provenance.origin).toEqual({ kind: 'unknown', reason: 'continuation-restore' });
        await context.flow.playNext();
        expect(context.entries.at(-1)?.context.provenance.origin).toEqual({ address: { path: [1], unit: { kind: 'scene', name: 'A' } }, kind: 'authored' });
        expect(context.flow.captureSaveContinuation().sourceFingerprint).toBe(fingerprint);
    });

    it('retires context owners on continuation restore even when the caller did not stop first', async () => {
        const context = await fixture({ A: [line('current')] }, {}, true);
        context.flow.start(); await settle();
        const old = context.entries[0].context;
        const saved = context.flow.captureSaveContinuation();
        context.flow.restoreSaveContinuation(saved);
        context.flow.injectCommands([line('stale child')], { entries: [old.provenance], owner: old });
        context.flow.start(); await settle(); await context.flow.playNext();
        expect(context.entries.map(entry => entry.command.text)).toEqual(['current', 'current']);
        expect(context.entries[1].context.occurrence).toBeGreaterThan(old.occurrence);
    });

    it('attributes generated presentation commands to their owner and cancels later effects after reset', async () => {
        const context = await fixture({ A: [{ assetUrl: 'room.png', type: 'scene_change' }] });
        const effects: ExecutionContext[] = [];
        context.flow.registerHandler(new SceneChangeHandler(context.flow));
        context.flow.registerHandler({ autoNext: true, execute: (_command, execution) => { effects.push(execution!); context.flow.stop(); }, type: 'transition' });
        context.flow.registerHandler({ autoNext: true, execute: (_command, execution) => { effects.push(execution!); }, type: 'background' });
        context.flow.start(); await settle();
        expect(effects).toHaveLength(1);
        expect(effects[0].provenance.origin).toMatchObject({ kind: 'generated', owner: { path: [0], unit: { kind: 'scene', name: 'A' } }, reason: 'scene-change-fade-out' });
    });
});
