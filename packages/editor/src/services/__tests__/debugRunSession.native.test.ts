import { expect, it, vi } from 'vitest';

import type { BaseCommand } from '../../../../core/src/types';
import type { DebugRunBinding } from '../debugRunSession';

import { EventBus } from '../../../../core/src/managers/EventBus';
import { FlowManager } from '../../../../core/src/managers/FlowManager';
import { SceneManager } from '../../../../core/src/managers/SceneManager';
import { holdNativeExecutionEntry, isNativeExecutionEntryHoldCurrent } from '../../../../core/src/runtime/executionEntryHold';
import { createDebugRunSession } from '../debugRunSession';
import { buildDebugSourceTargets } from '../debugSourceTargets';

async function fixture(script: BaseCommand[]) {
    const events = new EventBus(), logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn() };
    const scenes = new SceneManager({ assets: { preloadSceneAssets: async () => {} }, events, logger });
    scenes.loadOwnedContent({ A: script }); await scenes.jumpToScene('A');
    const flow = new FlowManager({ events, handlers: new Map(), logger: logger as never, scenes });
    const executed: string[] = [], state = { score: 0 };
    flow.registerHandler({ autoNext: true, execute: command => { state.score = command.value as number; }, type: 'set' });
    flow.registerHandler({ autoNext: true, execute: () => { executed.push('label'); }, type: 'label' });
    flow.registerHandler({ autoNext: false, execute: () => { executed.push('dialogue'); }, type: 'dialogue' });
    let owner = true, ready = true;
    const session = createDebugRunSession({ acquire: execution => holdNativeExecutionEntry(flow, execution),
        current: (lease, execution) => isNativeExecutionEntryHoldCurrent(lease, flow, execution), owns: () => owner,
        stop: (lease, execution) => { if (isNativeExecutionEntryHoldCurrent(lease, flow, execution)) flow.stop(); },
        subscribe: listener => { events.on('flow:execution', listener); return () => { events.off('flow:execution', listener); }; } });
    const index = buildDebugSourceTargets([{ commands: script, kind: 'scene', name: 'A' }]);
    if (index.status !== 'ready') throw new Error('Fixture target index unavailable.');
    const bindings = (): DebugRunBinding[] => index.targets.map(target => Object.freeze({ current: () => ready, target }));
    return { bindings, executed, flow, logger, scenes, session, setOwner: (value: boolean) => { owner = value; }, setReady: (value: boolean) => { ready = value; }, state };
}
async function settle() { for (let index = 0; index < 80; index++) await Promise.resolve(); }
const line = { lineId: 'target', speaker: '', text: 'Held', type: 'dialogue' };

it('runs the real prefix and holds native label/dialogue before each handler exactly once', async () => {
    const h = await fixture([{ key: 'score', op: 'set', type: 'set', value: 3 }, { name: 'target', type: 'label' }, line]);
    try {
        expect(h.session.arm(h.bindings())).toBe(true); h.flow.start(); await settle();
        expect(h.state.score).toBe(3); expect(h.executed).toEqual([]); expect(h.session.getSnapshot()).toMatchObject({ phase: 'held', target: { selector: { kind: 'label' } } });
        expect(h.session.continue()).toBe(true); await settle();
        expect(h.executed).toEqual(['label']); expect(h.session.getSnapshot()).toMatchObject({ phase: 'held', target: { selector: { kind: 'lineId' } } });
        expect(h.session.continue()).toBe(true); await settle();
        expect(h.executed).toEqual(['label', 'dialogue']); expect(h.state.score).toBe(3); expect(h.flow.isBusy).toBe(false); expect(h.logger.error).not.toHaveBeenCalled();
    } finally { h.session.dispose(); h.flow.destroy(); }
});

it('preserves the selected native entry across stale source, a fresh rebind, manual pause and another suspension', async () => {
    const h = await fixture([line]); let release: (() => void) | undefined;
    try {
        h.session.arm(h.bindings()); h.flow.start(); await settle(); const catalog = h.scenes.getOwnedContent(), selected = h.session.getSnapshot().execution;
        const epoch = catalog!.epoch;
        h.setReady(false); h.session.refresh(); h.flow.pause(); release = h.flow.acquireSuspension();
        h.setReady(true); h.session.refresh(); expect(h.session.continue()).toBe(false); expect(h.executed).toEqual([]);
        expect(h.session.rebindHeld(h.bindings()[0])).toBe(true); expect(h.session.getSnapshot().execution).toBe(selected);
        expect(h.session.continue()).toBe(true); await settle(); expect(h.executed).toEqual([]);
        h.flow.resume(); await settle(); expect(h.executed).toEqual([]); release(); release = undefined; await settle();
        expect(h.executed).toEqual(['dialogue']); expect(h.scenes.getOwnedContent()).toBe(catalog); expect(catalog!.epoch).toBe(epoch); expect(h.flow.currentPresentationContext).toBe(selected); expect(h.logger.error).not.toHaveBeenCalled();
    } finally { release?.(); h.session.dispose(); h.flow.destroy(); }
});

it('retires an old host owner without executing its held native entry or reviving on host ABA', async () => {
    const h = await fixture([line]);
    try {
        h.session.arm(h.bindings()); h.flow.start(); await settle(); h.setOwner(false); h.session.refresh(); await settle();
        expect(h.executed).toEqual([]); expect(h.flow.isBusy).toBe(false); expect(h.flow.isStarted).toBe(false);
        h.setOwner(true); expect(h.session.arm(h.bindings())).toBe(false); expect(h.session.getSnapshot().phase).toBe('retired');
    } finally { h.session.dispose(); h.flow.destroy(); }
});
