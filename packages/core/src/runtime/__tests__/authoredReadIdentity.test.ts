import { afterEach, describe, expect, it, vi } from 'vitest';

import type { BaseCommand, ExecutionContext } from '../../types';
import type { AuthoredReadOwner } from '../authoredReadIdentity';

import { BlockHandler } from '../../handlers/BlockHandler';
import { CallHandler } from '../../handlers/CallHandler';
import { JumpHandler } from '../../handlers/JumpHandler';
import { EventBus } from '../../managers/EventBus';
import { FlowManager } from '../../managers/FlowManager';
import { SceneManager } from '../../managers/SceneManager';
import { SchemaRegistry } from '../../schemas';
import { captureAuthoredReadOwner, hasAuthoredReadFlow } from '../authoredReadIdentity';
import { authoredProvenance, generatedProvenance } from '../commandProvenance';
import { commitJointModelRestore, prepareJointCheckpointRestore, prepareJointModelRestore } from '../jointModelRestore';
import { OwnedContentCatalog } from '../ownedContent';
import { OwnedFlowState } from '../ownedFlowState';

const line = (id = 'line', text = id): BaseCommand => ({ lineId: id, speaker: '', text, type: 'dialogue' });
const close: (() => void)[] = [];
async function fixture(scripts?: Record<string, BaseCommand[]>, macros: Record<string, BaseCommand[]> = {}, name?: string, owned = true) {
    const source = scripts ?? { A: [line('one'), line('two')] };
    const events = new EventBus(), logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn() };
    const scenes = new SceneManager({ assets: { preloadSceneAssets: async () => {} }, events, logger });
    if (owned) scenes.loadOwnedContent(source, macros); else scenes.loadScenes(source);
    await scenes.jumpToScene(name ?? Object.keys(source)[0]);
    const flow = new FlowManager({ events, handlers: new Map(), logger: logger as never, scenes });
    const seen: { command: BaseCommand; context: ExecutionContext; owner?: AuthoredReadOwner }[] = [];
    flow.registerHandlers([new CallHandler(logger as never, scenes, flow), new JumpHandler(scenes), new BlockHandler(flow),
        { autoNext: false, execute: (command, context) => { seen.push({ command, context: context!, owner: captureAuthoredReadOwner(flow, command, context) }); }, type: 'dialogue' }]);
    close.push(() => flow.destroy());
    return { events, flow, logger, scenes, seen };
}
async function flush() { for (let index = 0; index < 80; index++) await Promise.resolve(); }
afterEach(() => { vi.restoreAllMocks(); for (const dispose of close.splice(0)) dispose(); });

describe('authenticated native authored read identity', () => {
    it('captures the exact current owned presentation with an immutable canonical reference', async () => {
        const h = await fixture(); h.flow.start(); await flush(); const selected = h.seen[0];
        expect(selected.owner?.current()).toBe(true); expect(selected.owner?.reference).toEqual({ lineId: 'one', unit: { kind: 'scene', name: 'A' } });
        expect(Object.isFrozen(selected.owner)).toBe(true); expect(Object.isFrozen(selected.owner?.reference?.unit)).toBe(true);
    });
    it('refuses predispatched, copied, forged, foreign and wrong-command claims', async () => {
        const foreign = await fixture(), h = await fixture();
        const selected = vi.fn((context: ExecutionContext) => expect(captureAuthoredReadOwner(h.flow, h.scenes.getCommandAt(0)!, context)).toBeUndefined());
        h.events.on('flow:execution', selected); h.flow.start(); foreign.flow.start(); await flush();
        const getter = vi.fn(), item = h.seen[0];
        expect(selected).toHaveBeenCalledOnce();
        expect(captureAuthoredReadOwner(h.flow, item.command, { ...item.context })).toBeUndefined();
        expect(captureAuthoredReadOwner(foreign.flow, item.command, item.context)).toBeUndefined();
        expect(captureAuthoredReadOwner({}, item.command, item.context)).toBeUndefined();
        expect(captureAuthoredReadOwner(h.flow, { ...item.command }, item.context)).toBeUndefined();
        const fake = {}; Object.defineProperty(fake, 'generation', { get: getter });
        expect(captureAuthoredReadOwner(h.flow, item.command, fake as ExecutionContext)).toBeUndefined(); expect(getter).not.toHaveBeenCalled();
    });

    it('separates same-name scene/macro identities and retires the prior occurrence', async () => {
        const h = await fixture({ A: [line('shared'), { name: 'A', type: 'call' }] }, { A: [line('shared')] });
        h.flow.start(); await flush(); const first = h.seen[0]; await h.flow.playNext(); await flush();
        expect(first.owner?.current()).toBe(false); expect(h.seen[1].owner?.reference).toEqual({ lineId: 'shared', unit: { kind: 'macro', name: 'A' } });
        expect(h.seen[1].owner?.current()).toBe(true);
    });

    it('keeps an authored macro tail after jump B independent of execution namespace', async () => {
        const h = await fixture({ A: [{ name: 'm', type: 'call' }], B: [line('B')] }, { m: [{ to: 'B', type: 'jump' }, line('tail')] });
        h.flow.start(); await flush();
        expect(h.seen[0].context.executionScene).toBe('B'); expect(h.seen[0].owner?.reference).toEqual({ lineId: 'tail', unit: { kind: 'macro', name: 'm' } });
    });

    it('authenticates unknown and generated presentations without assigning an authored reference', async () => {
        const h = await fixture(); h.flow.injectCommands([line('one', 'Unknown')]); h.flow.start(); await flush();
        expect(h.seen[0].context.provenance.origin.kind).toBe('unknown'); expect(h.seen[0].owner?.current()).toBe(true); expect(h.seen[0].owner?.reference).toBeUndefined();
        await h.flow.playNext(); await flush(); const parent = h.seen[1].context;
        h.flow.injectCommands([line('one', 'Generated')], { entries: [generatedProvenance(parent, 'generated-dialogue')], owner: parent });
        await h.flow.playNext(); await flush();
        expect(h.seen[2].context.provenance.origin.kind).toBe('generated'); expect(h.seen[2].owner?.current()).toBe(true); expect(h.seen[2].owner?.reference).toBeUndefined();
    });

    it('requires unique normalized IDs within the known authored unit', async () => {
        const h = await fixture({ A: [line(' same '), { commands: [line('same')], type: 'block' }] }); h.flow.start(); await flush();
        expect(h.seen[0].owner?.current()).toBe(true); expect(h.seen[0].owner?.reference).toBeUndefined();
    });

    it('ignores opaque fake duplicate commands rather than invalidating a genuine ID', async () => {
        const h = await fixture({ A: [line('same'), { commands: [line('same')], opaque: { step: 0, type: 'for' }, type: 'plugin.payload' }] }); h.flow.start(); await flush();
        expect(h.seen[0].owner?.reference).toEqual({ lineId: 'same', unit: { kind: 'scene', name: 'A' } });
    });

    it.each([undefined, 'x'.repeat(513)])('does not invent an identity for invalid/missing ID %s', async id => {
        const h = await fixture({ A: [{ ...(id === undefined ? {} : { lineId: id }), speaker: '', text: 'Text', type: 'dialogue' }] }); h.flow.start(); await flush();
        expect(h.seen[0].owner?.current()).toBe(true); expect(h.seen[0].owner?.reference).toBeUndefined();
    });

    it.each(['preview', ' A ', '__proto__', 'N'.repeat(4096)])('preserves exact native scene names including %s', async name => {
        const h = await fixture(Object.fromEntries([[name, [line(' id ')]]])); h.flow.start(); await flush();
        expect(h.seen[0].owner?.reference).toEqual({ lineId: 'id', unit: { kind: 'scene', name } });
    });

    it.each(['stop', 'reset', 'destroy', 'next'])('retires actual presentation ownership after %s', async operation => {
        const h = await fixture(); h.flow.start(); await flush(); const item = h.seen[0];
        switch (operation) {
        case 'next': { await h.flow.playNext(); await flush(); break; }
        case 'reset': { h.flow.reset(); break; }
        case 'stop': { h.flow.stop(); break; }
        default: { h.flow.destroy(); }
        }
        expect(item.owner?.current()).toBe(false); expect(captureAuthoredReadOwner(h.flow, item.command, item.context)).toBeUndefined();
    });

    it('cannot mint a fresh owner for an old presentation after same-scene navigation', async () => {
        const h = await fixture(); h.flow.start(); await flush(); const item = h.seen[0];
        await h.scenes.jumpToScene('A');
        expect(captureAuthoredReadOwner(h.flow, item.command, item.context)).toBeUndefined(); expect(item.owner?.current()).toBe(false);
    });

    it.each(['unit', 'catalog', 'registry'])('retires source ownership after %s replacement', async operation => {
        const h = await fixture(); h.flow.start(); await flush(); const item = h.seen[0], original = SchemaRegistry.get('dialogue')!;
        try {
            if (operation === 'unit') h.scenes.addScene('A', [line('one', 'Replacement')]);
            else if (operation === 'catalog') h.scenes.loadOwnedContent({ A: [line('one')] });
            else SchemaRegistry.register('dialogue', original.refine(() => true));
            expect(item.owner?.current()).toBe(false); expect(captureAuthoredReadOwner(h.flow, item.command, item.context)).toBeUndefined();
        } finally { if (operation === 'registry') SchemaRegistry.register('dialogue', original); }
    });

    it('rebuilds pure identity data for a replacement unit containing new duplicate IDs', async () => {
        const h = await fixture(); h.flow.start(); await flush(); expect(h.seen[0].owner?.reference).toBeDefined();
        h.flow.stop(); h.scenes.addScene('A', [line('one'), line('one')]); await h.scenes.jumpToScene('A'); h.flow.start(); await flush();
        expect(h.seen.at(-1)?.owner?.current()).toBe(true); expect(h.seen.at(-1)?.owner?.reference).toBeUndefined();
    });

    it.each(['native', 'wire'])('authenticates genuine %s restored replay without reusing an old owner', async mode => {
        const h = await fixture(); h.flow.start(); await flush(); const first = h.seen[0];
        const handle = h.flow.captureContinuationCheckpoint(), wire = h.flow.captureSaveContinuation(); await h.flow.playNext(); await flush();
        const plan = mode === 'native' ? await prepareJointCheckpointRestore(h.scenes, h.flow, handle) : await prepareJointModelRestore(h.scenes, h.flow, 'A', wire.nextIndex, wire);
        commitJointModelRestore(h.scenes, h.flow, plan); await h.flow.playNext(); await flush();
        expect(first.owner?.current()).toBe(false); expect(h.seen.at(-1)?.context).not.toBe(first.context);
        expect(h.seen.at(-1)?.owner?.current()).toBe(true); expect(h.seen.at(-1)?.owner?.reference).toEqual(first.owner?.reference);
    });

    it('keeps captured native proof independent of public getter/method overrides', async () => {
        const h = await fixture(); h.flow.start(); await flush(); const getter = vi.fn(), item = h.seen[0];
        Object.defineProperty(h.flow, 'presentation', { configurable: true, get: getter });
        expect(item.owner?.current()).toBe(false); expect(captureAuthoredReadOwner(h.flow, item.command, item.context)).toBeUndefined(); expect(getter).not.toHaveBeenCalled();
        Object.defineProperty(h.flow, 'presentation', { configurable: true, value: undefined, writable: true });
    });

    it.each(['flow', 'scene', 'catalog', 'state'])('refuses changed %s prototype methods without dispatching them', async kind => {
        const h = await fixture(); h.flow.start(); await flush(); const item = h.seen[0];
        const targets = { catalog: () => vi.spyOn(OwnedContentCatalog.prototype, 'version'), flow: () => vi.spyOn(FlowManager.prototype, 'getHandler'),
            scene: () => vi.spyOn(SceneManager.prototype, 'getOwnedContent'), state: () => vi.spyOn(OwnedFlowState.prototype, 'entry') };
        const spy = targets[kind as keyof typeof targets]();
        spy.mockImplementation(() => { throw new Error('Overridden implementation.'); });
        expect(item.owner?.current()).toBe(false); expect(spy).not.toHaveBeenCalled(); spy.mockRestore(); expect(item.owner?.current()).toBe(false);
    });

    it('does not trust legacy mutable source or subclass implementations as native ownership', async () => {
        const h = await fixture({ A: [line('one')] }, {}, 'A', false); h.flow.start(); await flush(); expect(h.seen[0].owner?.current()).toBe(true); expect(h.seen[0].owner?.reference).toBeUndefined();
        class CustomFlow extends FlowManager {}
        const custom = new CustomFlow({ events: h.events, handlers: new Map(), logger: h.logger as never, scenes: h.scenes }); close.push(() => custom.destroy());
        expect(captureAuthoredReadOwner(custom, h.seen[0].command, h.seen[0].context)).toBeUndefined();
    });

    it.each([250, 2000, 8000])('indexes and checks %i owned roots without serializing or running schemas', async roots => {
        const h = await fixture({ A: Array.from({ length: roots }, (_, index) => line('L' + index)) });
        const json = vi.spyOn(JSON, 'stringify'), schemas = vi.spyOn(SchemaRegistry, 'getCommandSchema');
        h.flow.start(); await flush(); const item = h.seen[0];
        for (let index = 0; index < 100; index++) expect(captureAuthoredReadOwner(h.flow, item.command, item.context)?.current()).toBe(true);
        expect(json).not.toHaveBeenCalled(); expect(schemas).not.toHaveBeenCalled();
    });

    it('reports native registration without consulting overridable state', async () => {
        const getter = vi.fn(), h = await fixture(); expect(hasAuthoredReadFlow(h.flow)).toBe(true);
        const fake = {}; Object.defineProperty(fake, 'currentPresentationContext', { get: getter });
        expect(hasAuthoredReadFlow(fake)).toBe(false); expect(getter).not.toHaveBeenCalled(); h.flow.destroy(); expect(hasAuthoredReadFlow(h.flow)).toBe(true);
    });

    it('does not authenticate caller-provided authored provenance for cloned injected commands', async () => {
        const h = await fixture(); h.flow.start(); await flush(); const parent = h.seen[0].context;
        h.flow.injectCommands([line('one', 'Forged')], { entries: [authoredProvenance('scene', 'A', [0])], owner: parent });
        await h.flow.playNext(); await flush(); const injected = h.seen[1];
        expect(injected.context.provenance.origin.kind).toBe('unknown'); expect(injected.owner?.current()).toBe(true); expect(injected.owner?.reference).toBeUndefined();
    });

    it('does not fabricate an owner for a direct command with no current native presentation', async () => {
        const h = await fixture(); await h.flow.runCommand(line('one')); await flush();
        expect(h.seen[0].owner).toBeUndefined(); expect(h.flow.currentPresentationContext).toBeUndefined();
    });

    it('retains native classification even if its prototype was changed before construction', async () => {
        const spy = vi.spyOn(FlowManager.prototype, 'getHandler');
        const h = await fixture(); h.flow.start(); await flush();
        expect(hasAuthoredReadFlow(h.flow)).toBe(true); expect(h.seen[0].owner).toBeUndefined(); spy.mockRestore();
    });

    it('retires the source operation on a direct handler table replacement', async () => {
        const h = await fixture(); h.flow.start(); await flush(); const item = h.seen[0];
        const handlers = Reflect.get(h.flow, 'handlers') as Map<string, unknown>;
        handlers.set('dialogue', { autoNext: false, execute: () => {}, type: 'dialogue' });
        expect(item.owner?.current()).toBe(false); expect(hasAuthoredReadFlow(h.flow)).toBe(true);
    });

});
