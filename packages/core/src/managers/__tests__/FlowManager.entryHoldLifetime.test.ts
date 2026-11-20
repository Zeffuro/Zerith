import { expect, it, vi } from 'vitest';

import type { CommandHandlerRegistry } from '../../interfaces/ICommandHandler';
import type { ExecutionEntryHold } from '../../runtime/executionEntryHold';
import type { BaseCommand, ExecutionContext } from '../../types';

import { CallHandler } from '../../handlers/CallHandler';
import { ChoiceHandler } from '../../handlers/ChoiceHandler';
import { ForHandler } from '../../handlers/ForHandler';
import { GotoHandler } from '../../handlers/GotoHandler';
import { JumpHandler } from '../../handlers/JumpHandler';
import { SetHandler } from '../../handlers/SetHandler';
import { runGeneratedCommand } from '../../runtime/commandProvenance';
import { holdNativeExecutionEntry } from '../../runtime/executionEntryHold';
import { jointRestoreParticipants } from '../../runtime/jointRestoreRegistry';
import { SchemaRegistry } from '../../schemas';
import { EventBus } from '../EventBus';
import { FlowManager } from '../FlowManager';
import { SceneManager } from '../SceneManager';
import { StateManager } from '../StateManager';

vi.mock('../../handlers/choice/ChoiceRenderer', () => ({ captureChoiceRendering() {}, ChoiceRenderer: class {
    create() {} destroy() {} setSelected() {}
} }));

async function fixture(script: BaseCommand[] = [{ duration: 0, type: 'wait' }]) {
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

it('unblocks a retired generated cue under suspension without admitting it or releasing the suspension', async () => {
    const h = await fixture();
    const cue = new AbortController(), release = h.flow.acquireSuspension();
    const seen = vi.fn(); h.events.on('flow:execution', seen);
    try {
        const pending = runGeneratedCommand(h.flow, { duration: 0, type: 'wait' }, undefined, 'dialogue-cue', cue.signal);
        cue.abort(); await pending;
        expect(seen).not.toHaveBeenCalled();
        const ordinary = h.flow.runCommand({ duration: 0, type: 'wait' }); await settle();
        expect(seen).not.toHaveBeenCalled();
        release(); await ordinary;
        expect(h.seen).toHaveLength(1);
    } finally { release(); h.flow.destroy(); }
});

it('does not drop a suspended cue when an attempted navigation leaves the current scene intact', async () => {
    const h = await fixture();
    const cue = new AbortController(), release = h.flow.acquireSuspension();
    try {
        const pending = runGeneratedCommand(h.flow, { duration: 0, type: 'wait' }, undefined, 'dialogue-cue', cue.signal);
        await h.scenes.jumpToScene('missing');
        expect(h.scenes.currentSceneName).toBe('A');
        release(); await pending;
        expect(h.seen).toHaveLength(1);
    } finally { release(); h.flow.destroy(); }
});

it.each(['in the event', 'while held'])('retires a cue entry %s without stopping the parent pump', async boundary => {
    const h = await fixture([{ commands: [], type: 'block' }, { duration: 1, type: 'wait' }]);
    const cue = new AbortController(); let lease: ExecutionEntryHold | undefined;
    const execute = vi.fn(); h.flow.registerHandler({ execute, type: 'flash' });
    h.flow.registerHandler({ autoNext: true, execute: (_command, context) => runGeneratedCommand(h.flow, { type: 'flash' }, context, 'dialogue-cue', cue.signal), type: 'block' });
    h.events.on('flow:skip_requested', () => cue.abort());
    h.events.on('flow:execution', context => {
        if (context.commandType !== 'flash') return;
        lease = holdNativeExecutionEntry(h.flow, context);
        if (boundary === 'in the event') h.flow.requestSkip();
    });
    try {
        h.flow.start(); await settle();
        if (boundary === 'while held') {
            expect(lease?.current()).toBe(true);
            expect(h.seen).toHaveLength(0);
            h.flow.requestSkip(); await settle();
        }
        expect(lease?.current()).toBe(false);
        expect(execute).not.toHaveBeenCalled();
        expect(h.seen).toHaveLength(1);
        expect(h.logger.error).not.toHaveBeenCalled();
    } finally { h.flow.destroy(); }
});

it.each(['stop', 'reset', 'destroy'] as const)('%s retires before callbacks and late releases cannot unblock a newer entry', async operation => {
    const h = await fixture(); const leases: ExecutionEntryHold[] = [];
    h.events.on('flow:execution', context => { leases.push(holdNativeExecutionEntry(h.flow, context)!); });
    try {
        h.flow.start(); await settle(); expect(leases[0].current()).toBe(true);
        if (operation === 'destroy') {
            h.flow.registerHandler({ destroy() { expect(leases[0].current()).toBe(false); }, execute() {}, type: 'custom' });
            h.flow.destroy(); await settle(); expect(h.seen).toHaveLength(0); return;
        }
        h.flow[operation](); expect(leases[0].current()).toBe(false);
        await h.scenes.jumpToScene('A'); h.flow.start(); await settle(); expect(leases).toHaveLength(2);
        leases[0].release(); await settle(); expect(leases[1].current()).toBe(true); expect(h.seen).toHaveLength(0);
        leases[1].release(); await settle(); expect(h.seen).toHaveLength(1);
    } finally { h.flow.destroy(); }
});

it.each(['scene', 'macro', 'replace', 'close', 'reload', 'legacy', 'inject', 'provenance', 'jump', 'cancel'] as const)('%s source mutation cancels only the held dispatch and its root tail', async operation => {
    const h = await fixture([{ duration: 0, type: 'wait' }, { duration: 1, type: 'wait' }]);
    const other = await fixture(); let lease: ExecutionEntryHold | undefined; let foreign: ExecutionEntryHold | undefined;
    h.events.on('flow:execution', context => { lease = holdNativeExecutionEntry(h.flow, context); });
    other.events.on('flow:execution', context => { foreign = holdNativeExecutionEntry(other.flow, context); });
    try {
        h.flow.start(); other.flow.start(); await settle();
        if (operation === 'scene') h.scenes.addScene('A', [{ duration: 3, type: 'wait' }]);
        if (operation === 'macro') h.scenes.registerTemplate('M', [{ duration: 3, type: 'wait' }]);
        if (operation === 'replace') h.scenes.getOwnedContent()!.replace({ kind: 'scene', name: 'A' }, [{ duration: 3, type: 'wait' }]);
        if (operation === 'close') h.scenes.getOwnedContent()!.close();
        if (operation === 'reload') h.scenes.loadOwnedContent({ A: [{ duration: 3, type: 'wait' }] });
        if (operation === 'legacy') h.scenes.loadScenes({ A: [{ duration: 3, type: 'wait' }] });
        if (operation === 'inject') h.scenes.injectCommands([{ duration: 3, type: 'wait' }]);
        if (operation === 'provenance') h.scenes.restoreSceneProvenance();
        if (operation === 'jump') void h.scenes.jumpToScene('B');
        if (operation === 'cancel') h.scenes.cancelSceneLoad();
        expect(lease?.current()).toBe(false); expect(foreign?.current()).toBe(true);
        await settle(); expect(h.seen).toHaveLength(0); expect(h.flow.isBusy).toBe(false);
        foreign!.release(); await settle(); expect(other.seen).toHaveLength(1);
    } finally { h.flow.destroy(); other.flow.destroy(); }
});

it('new direct dispatch retires an older held entry without cancelling the newer one', async () => {
    const h = await fixture(); const leases: ExecutionEntryHold[] = [];
    h.events.on('flow:execution', context => { leases.push(holdNativeExecutionEntry(h.flow, context)!); });
    try {
        h.flow.start(); await settle(); const next = h.flow.runCommand({ duration: 1, type: 'wait' }); await settle();
        expect(leases).toHaveLength(2); expect(leases[0].current()).toBe(false); expect(leases[1].current()).toBe(true);
        leases[0].release(); await settle(); expect(h.seen).toHaveLength(0);
        leases[1].release(); await next; expect(h.seen).toHaveLength(1); expect(h.seen[0].occurrence).toBe(2);
    } finally { h.flow.destroy(); }
});

it.each(['reset', 'destroy', 'source', 'nested'] as const)('handles synchronous %s reentry inside the acquisition event', async operation => {
    const h = await fixture(); const leases: ExecutionEntryHold[] = []; let calls = 0;
    h.events.on('flow:execution', context => {
        leases.push(holdNativeExecutionEntry(h.flow, context)!);
        if (calls++ > 0) return;
        if (operation === 'reset') h.flow.reset();
        if (operation === 'destroy') h.flow.destroy();
        if (operation === 'source') h.scenes.addScene('A', [{ duration: 1, type: 'wait' }]);
        if (operation === 'nested') void h.flow.runCommand({ duration: 1, type: 'wait' });
    });
    try {
        h.flow.start(); await settle(); expect(leases[0].current()).toBe(false); expect(h.seen).toHaveLength(0);
        if (operation === 'nested') { expect(leases[1].current()).toBe(true); leases[0].release(); leases[1].release(); await settle(); expect(h.seen).toHaveLength(1); }
    } finally { h.flow.destroy(); }
});

it('retires before scene cancellation events so a reentrant new playback remains owned', async () => {
    const h = await fixture(); const leases: ExecutionEntryHold[] = [];
    h.events.on('flow:execution', context => { leases.push(holdNativeExecutionEntry(h.flow, context)!); });
    try {
        h.flow.start(); await settle();
        h.events.on('scene:loading', () => { expect(leases[0].current()).toBe(false); h.flow.stop(); });
        await h.scenes.jumpToScene('B'); h.flow.start(); await settle();
        expect(leases[1].current()).toBe(true); leases[0].release(); await settle(); expect(h.seen).toHaveLength(0);
        leases[1].release(); await settle(); expect(h.seen[0].executionScene).toBe('B');
    } finally { h.flow.destroy(); }
});

it('refuses accessor replacements without invoking them or reviving after an ABA repair', async () => {
    const h = await fixture(); let lease: ExecutionEntryHold | undefined;
    h.events.on('flow:execution', context => { lease = holdNativeExecutionEntry(h.flow, context); });
    try {
        h.flow.start(); await settle(); const previous = Object.getOwnPropertyDescriptor(h.flow, 'scenes')!; const get = vi.fn(() => h.scenes);
        Object.defineProperty(h.flow, 'scenes', { configurable: true, get });
        expect(lease?.current()).toBe(false); expect(get).not.toHaveBeenCalled();
        Object.defineProperty(h.flow, 'scenes', previous); expect(lease?.current()).toBe(false);
        await settle(); expect(h.seen).toHaveLength(0);
    } finally { h.flow.destroy(); }
});

it('holds a repeated loop occurrence and preserves macro jump plus queued tail controls', async () => {
    const h = await fixture([{ name: 'M', type: 'call' }]);
    h.scenes.registerTemplate('M', [{ body: [{ duration: 0, type: 'wait' }], from: 0, iterator: 'i', to: 1, type: 'for' }, { to: 'B', type: 'jump' }, { duration: 3, type: 'wait' }]);
    h.flow.registerHandlers([new CallHandler(h.logger as never, h.scenes, h.flow), new ForHandler(h.flow), new SetHandler(new StateManager(h.events)), new JumpHandler(h.scenes)]);
    let lease: ExecutionEntryHold | undefined;
    h.events.on('flow:execution', context => { if (context.provenance.iterations.at(-1)?.value === 1 && context.commandType === 'wait') lease = holdNativeExecutionEntry(h.flow, context); });
    try {
        h.flow.start(); await settle(); expect(h.seen).toHaveLength(1); expect(lease?.current()).toBe(true);
        const foreign = h.flow.acquireSuspension(); lease!.release(); await settle(); expect(h.seen).toHaveLength(1);
        foreign(); await settle(); expect(h.seen.map(context => context.executionScene)).toEqual(['A', 'A', 'B', 'B']);
        expect(h.seen[2].provenance.origin).toEqual({ address: { path: [2], unit: { kind: 'macro', name: 'M' } }, kind: 'authored' });
        expect(h.logger.error).not.toHaveBeenCalled();
    } finally { h.flow.destroy(); }
});

it('retires holds created reentrantly during fresh catalog validation before publication', async () => {
    const h = await fixture(); const leases: ExecutionEntryHold[] = [];
    const schema = SchemaRegistry.get('wait')!; let enter = false;
    h.events.on('flow:execution', context => { leases.push(holdNativeExecutionEntry(h.flow, context)!); });
    try {
        h.flow.start(); await settle();
        SchemaRegistry.register('wait', schema.refine(() => {
            expect(leases[0].current()).toBe(false);
            if (!enter) { enter = true; void h.flow.runCommand({ duration: 2, type: 'wait' }); }
            return true;
        }));
        h.scenes.getOwnedContent()!.replace({ kind: 'scene', name: 'A' }, [{ duration: 3, type: 'wait' }]);
        expect(leases).toHaveLength(2); expect(leases.every(lease => !lease.current())).toBe(true);
        await settle(); expect(h.seen).toHaveLength(0); expect(h.flow.isBusy).toBe(false);
    } finally { SchemaRegistry.register('wait', schema); h.flow.destroy(); }
});

it.each(['scene', 'flow'] as const)('native joint %s adoption retires held dispatch without inline user callbacks', async manager => {
    const h = await fixture(); let lease: ExecutionEntryHold | undefined;
    const participants = jointRestoreParticipants(h.scenes, h.flow);
    const target = h.scenes.captureSceneContinuation();
    const scene = participants.scene.stage('A', { ...target, injectedCommands: [] });
    const flow = participants.flow.stage(scene), model = participants.scene.finish(scene, flow);
    h.events.on('flow:execution', context => { lease = holdNativeExecutionEntry(h.flow, context); });
    try {
        h.flow.start(); await settle(); const emit = vi.spyOn(h.events, 'emit');
        if (manager === 'scene') participants.scene.adopt(model); else participants.flow.adopt(flow);
        expect(lease?.current()).toBe(false); expect(emit).not.toHaveBeenCalled(); expect(h.seen).toHaveLength(0);
        await settle(); expect(h.seen).toHaveLength(0);
    } finally { h.flow.destroy(); }
});

it('closes the scope before ordinary handler navigation and content replacement', async () => {
    const h = await fixture(); let lease: ExecutionEntryHold | undefined;
    h.events.once('flow:execution', context => { lease = holdNativeExecutionEntry(h.flow, context); });
    const execute = vi.fn(async () => {
        expect(lease?.current()).toBe(false);
        h.scenes.registerTemplate('M', [{ duration: 2, type: 'wait' }]);
        await h.scenes.jumpToScene('B');
    });
    h.flow.registerHandler({ autoNext: false, execute, type: 'wait' });
    try {
        h.flow.start(); await settle(); expect(execute).not.toHaveBeenCalled();
        lease!.release(); await settle(); expect(execute).toHaveBeenCalledTimes(1); expect(h.scenes.currentSceneName).toBe('B');
        expect(h.flow.isBusy).toBe(false); expect(h.logger.error).not.toHaveBeenCalled();
    } finally { h.flow.destroy(); }
});

it('holds a real choice before presentation and then preserves selected-child provenance', async () => {
    const h = await fixture([{ options: [{ commands: [{ duration: 1, type: 'wait' }], label: 'Same' }, { commands: [{ duration: 2, type: 'wait' }], label: 'Same' }], type: 'choice' }]);
    let lease: ExecutionEntryHold | undefined; const shown = vi.fn();
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 1; });
    h.flow.registerHandler(new ChoiceHandler({} as never, h.events, h.flow));
    h.events.on('choice:shown', shown);
    h.events.once('flow:execution', context => { lease = holdNativeExecutionEntry(h.flow, context); });
    try {
        h.flow.start(); await settle(); expect(shown).not.toHaveBeenCalled(); expect(h.flow.currentPresentationContext).toBeUndefined();
        lease!.release(); await settle(); expect(shown).toHaveBeenCalledOnce(); expect(h.flow.currentPresentationSettled).toBe(true);
        h.events.emit('input:choose', 1); await settle(); expect(h.seen).toHaveLength(1);
        expect(h.seen[0].provenance.origin).toEqual({ address: { path: [0, 'options', 1, 'commands', 0], unit: { kind: 'scene', name: 'A' } }, kind: 'authored' });
        expect(h.logger.error).not.toHaveBeenCalled();
    } finally { h.flow.destroy(); vi.unstubAllGlobals(); }
});

it('does not grant a native lease to a subclass or foreign scene implementation', async () => {
    const h = await fixture(); class CustomFlow extends FlowManager {}
    const custom = new CustomFlow({ events: h.events, handlers: new Map(), logger: h.logger as never, scenes: h.scenes });
    const foreign = new FlowManager({ events: h.events, handlers: new Map(), logger: h.logger as never, scenes: { ...h.scenes } as never });
    let selected: ExecutionContext | undefined;
    h.events.once('flow:execution', context => { selected = context; });
    try {
        h.flow.start(); await settle(); expect(selected).toBeDefined();
        expect(holdNativeExecutionEntry(custom, selected!)).toBeUndefined();
        expect(holdNativeExecutionEntry(foreign, selected!)).toBeUndefined();
    } finally { h.flow.destroy(); custom.destroy(); foreign.destroy(); }
});

it('retires a held entry when another native pump advances the same scene manager', async () => {
    const h = await fixture([{ duration: 0, type: 'wait' }, { duration: 1, type: 'wait' }]);
    const events = new EventBus(); const other = new FlowManager({ events, handlers: new Map(), logger: h.logger as never, scenes: h.scenes });
    const execute = vi.fn(); other.registerHandler({ autoNext: true, execute, type: 'wait' });
    let lease: ExecutionEntryHold | undefined;
    h.events.once('flow:execution', context => { lease = holdNativeExecutionEntry(h.flow, context); });
    try {
        h.flow.start(); await settle(); other.start(); await settle();
        expect(execute).toHaveBeenCalledOnce(); expect(h.flow.isBusy).toBe(false);
        expect(lease?.current()).toBe(false); expect(h.seen).toHaveLength(0);
    } finally { h.flow.destroy(); other.destroy(); }
});

it('retires and wakes a held scope when an execution observer throws', async () => {
    const h = await fixture([{ duration: 0, type: 'wait' }, { duration: 1, type: 'wait' }]);
    let lease: ExecutionEntryHold | undefined;
    h.events.once('flow:execution', context => { lease = holdNativeExecutionEntry(h.flow, context); throw new Error('observer failure'); });
    try {
        h.flow.start(); await settle(); expect(h.seen).toHaveLength(0); expect(h.flow.isBusy).toBe(false);
        expect(lease?.current()).toBe(false); lease!.release(); expect(h.logger.error).toHaveBeenCalledOnce();
    } finally { h.flow.destroy(); }
});

it('does not cancel a newer playback created by an old handler cleanup callback', async () => {
    const h = await fixture(); const leases: ExecutionEntryHold[] = [];
    h.flow.registerHandler({ destroy() {
        expect(leases[0].current()).toBe(false); h.flow.stop(); h.scenes.currentIndex = 0; h.flow.start();
    }, execute() {}, type: 'cleanup' });
    h.events.on('flow:execution', context => { leases.push(holdNativeExecutionEntry(h.flow, context)!); });
    try {
        h.flow.start(); await settle(); void h.flow.unregisterHandler('cleanup'); await settle();
        expect(leases).toHaveLength(2); expect(leases[1].current()).toBe(true);
        leases[0].release(); await settle(); expect(h.seen).toHaveLength(0); expect(h.flow.isBusy).toBe(true);
        leases[1].release(); await settle(); expect(h.seen).toHaveLength(1);
    } finally { h.flow.destroy(); }
});

it.each(['flow', 'scene', 'catalog'] as const)('latches retirement after an observed native %s prototype change and repair', async changed => {
    const h = await fixture(); let context: ExecutionContext | undefined; let lease: ExecutionEntryHold | undefined;
    const target = changed === 'flow' ? h.flow : (changed === 'scene' ? h.scenes : h.scenes.getOwnedContent()!);
    const prototype = Reflect.getPrototypeOf(target);
    h.events.once('flow:execution', selected => { context = selected; lease = holdNativeExecutionEntry(h.flow, selected); });
    try {
        h.flow.start(); await settle(); expect(lease?.current()).toBe(true);
        Object.setPrototypeOf(target, Object.create(prototype) as object); expect(lease?.current()).toBe(false);
        Object.setPrototypeOf(target, prototype); expect(lease?.current()).toBe(false);
        expect(holdNativeExecutionEntry(h.flow, context!)).toBeUndefined();
        await settle(); expect(h.flow.isBusy).toBe(false); expect(h.seen).toHaveLength(0);
    } finally { Object.setPrototypeOf(target, prototype); h.flow.destroy(); }
});

it('native direct Goto retires only the shared source hold before writing the cursor', async () => {
    const h = await fixture([{ duration: 0, type: 'wait' }, { duration: 1, type: 'wait' }, { name: 'L', type: 'label' }]);
    const foreign = await fixture(); let lease: ExecutionEntryHold | undefined; let foreignLease: ExecutionEntryHold | undefined;
    const events = new EventBus(); const other = new FlowManager({ events, handlers: new Map(), logger: h.logger as never, scenes: h.scenes });
    other.registerHandler(new GotoHandler(h.logger as never, h.scenes));
    h.events.once('flow:execution', context => { lease = holdNativeExecutionEntry(h.flow, context); });
    foreign.events.once('flow:execution', context => { foreignLease = holdNativeExecutionEntry(foreign.flow, context); });
    try {
        h.flow.start(); foreign.flow.start(); await settle();
        await other.runCommand({ label: 'L', type: 'goto' }); await settle();
        expect(h.scenes.currentIndex).toBe(2); expect(h.flow.isBusy).toBe(false); expect(h.seen).toHaveLength(0);
        expect(lease?.current()).toBe(false); expect(foreignLease?.current()).toBe(true); expect(other.isBusy).toBe(false);
        foreignLease!.release(); await settle(); expect(foreign.seen).toHaveLength(1); expect(h.logger.error).not.toHaveBeenCalled();
    } finally { h.flow.destroy(); other.destroy(); foreign.flow.destroy(); }
});

it('native Goto retains missing-label no-op behavior and foreign manager cursor writes', async () => {
    const h = await fixture(); let lease: ExecutionEntryHold | undefined;
    h.events.once('flow:execution', context => { lease = holdNativeExecutionEntry(h.flow, context); });
    try {
        h.flow.start(); await settle(); const goto = new GotoHandler(h.logger as never, h.scenes);
        await goto.execute({ label: 'missing', type: 'goto' }); expect(lease?.current()).toBe(true);
        const foreign = { currentIndex: 9, script: [{ name: 'L', type: 'label' }] };
        await new GotoHandler(h.logger as never, foreign as never).execute({ label: 'L', type: 'goto' });
        expect(foreign.currentIndex).toBe(0); expect(lease?.current()).toBe(true);
        lease!.release(); await settle(); expect(h.seen).toHaveLength(1);
    } finally { h.flow.destroy(); }
});

it('retires getter-created holds immediately before handler registry publication', async () => {
    const h = await fixture(); const leases: ExecutionEntryHold[] = []; const read = vi.fn();
    h.events.on('flow:execution', context => { leases.push(holdNativeExecutionEntry(h.flow, context)!); });
    try {
        h.flow.start(); await settle();
        h.flow.registerHandler({ execute() {}, get type() {
            read(); expect(leases[0].current()).toBe(false); void h.flow.runCommand({ duration: 2, type: 'wait' }); return 'custom';
        } });
        expect(read).toHaveBeenCalledOnce(); expect(leases).toHaveLength(2);
        await settle(); expect(h.flow.isBusy).toBe(false); expect(h.seen).toHaveLength(0);
        expect(leases.every(lease => !lease.current())).toBe(true);
    } finally { h.flow.destroy(); }
});

it('refuses native capabilities for callback-bearing constructor registries while preserving legacy dispatch', async () => {
    const h = await fixture(); const events = new EventBus(); const handlers: CommandHandlerRegistry = new Map();
    const set = handlers.set.bind(handlers); const execute = vi.fn(); let armed = false; let next: Promise<void> | undefined;
    handlers.set = (key, value) => {
        if (armed) { armed = false; next = flow.runCommand({ duration: 1, type: 'wait' }); }
        return set(key, value);
    };
    const flow = new FlowManager({ events, handlers, logger: h.logger as never, scenes: h.scenes });
    flow.registerHandler({ autoNext: true, execute, type: 'wait' });
    const leases: (ExecutionEntryHold | undefined)[] = [];
    events.on('flow:execution', context => { leases.push(holdNativeExecutionEntry(flow, context)); });
    try {
        flow.start(); await settle(); expect(execute).toHaveBeenCalledOnce(); expect(leases).toEqual([undefined]);
        armed = true; flow.registerHandler({ execute() {}, type: 'custom' }); await next; await settle();
        expect(execute).toHaveBeenCalledTimes(2); expect(leases).toEqual([undefined, undefined]);
    } finally { flow.destroy(); h.flow.destroy(); }
});

it('latches retirement after an observed registry callback installation and repair', async () => {
    const h = await fixture(); const leases: ExecutionEntryHold[] = [];
    h.events.on('flow:execution', context => { leases.push(holdNativeExecutionEntry(h.flow, context)!); });
    try {
        h.flow.start(); await settle(); Object.defineProperty(h.handlers, 'set', { configurable: true, value: h.handlers.set.bind(h.handlers) });
        expect(leases[0].current()).toBe(false); Reflect.deleteProperty(h.handlers, 'set'); expect(leases[0].current()).toBe(false);
        await settle(); expect(h.seen).toHaveLength(0); expect(h.flow.isBusy).toBe(false);
        h.flow.stop(); h.scenes.currentIndex = 0; h.flow.start(); await settle(); expect(leases[1].current()).toBe(true);
        leases[1].release(); await settle(); expect(h.seen).toHaveLength(1);
    } finally { h.flow.destroy(); }
});
