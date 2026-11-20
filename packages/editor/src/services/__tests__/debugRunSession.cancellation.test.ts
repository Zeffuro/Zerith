import { expect, it, vi } from 'vitest';

import type { BaseCommand, ExecutionContext } from '../../../../core/src/types';
import type { DebugRunBinding, DebugRunHold } from '../debugRunSession';

import { EventBus } from '../../../../core/src/managers/EventBus';
import { FlowManager } from '../../../../core/src/managers/FlowManager';
import { SceneManager } from '../../../../core/src/managers/SceneManager';
import { holdNativeExecutionEntry, isNativeExecutionEntryHoldCurrent } from '../../../../core/src/runtime/executionEntryHold';
import { createDebugRunSession } from '../debugRunSession';
import { buildDebugSourceTargets } from '../debugSourceTargets';

async function fixture() {
    const script: BaseCommand[] = [{ lineId: 'A', speaker: '', text: 'A', type: 'dialogue' }, { lineId: 'B', speaker: '', text: 'B', type: 'dialogue' }];
    const events = new EventBus(), logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn() };
    const scenes = new SceneManager({ assets: { preloadSceneAssets: async () => {} }, events, logger });
    scenes.loadOwnedContent({ A: script }); await scenes.jumpToScene('A');
    const flow = new FlowManager({ events, handlers: new Map(), logger: logger as never, scenes });
    const execute = vi.fn<(command: BaseCommand) => void>(); flow.registerHandler({ autoNext: false, execute, type: 'dialogue' });
    let callback: (() => void) | undefined, owner = true;
    const stop = vi.fn((hold: DebugRunHold, execution: ExecutionContext) => { if (isNativeExecutionEntryHoldCurrent(hold, flow, execution)) flow.stop(); });
    const session = createDebugRunSession({ acquire: execution => holdNativeExecutionEntry(flow, execution),
        current: (hold, execution) => isNativeExecutionEntryHoldCurrent(hold, flow, execution), owns: () => owner, stop,
        subscribe: listener => { events.on('flow:execution', listener); return () => { events.off('flow:execution', listener); }; } });
    const index = buildDebugSourceTargets([{ commands: script, kind: 'scene', name: 'A' }]);
    if (index.status !== 'ready') throw new Error('Fixture target index unavailable.');
    const bindings: DebugRunBinding[] = index.targets.map((target, position) => Object.freeze({ current: () => {
        if (position === 0) { const action = callback; callback = undefined; action?.(); }
        return true;
    }, target }));
    return { bindings, execute, flow, logger, scenes, session, setCallback: (value: () => void) => { callback = value; }, setOwner: (value: boolean) => { owner = value; }, stop };
}
async function settle() { for (let index = 0; index < 80; index++) await Promise.resolve(); }

it.each(['cancel', 'dispose', 'owner-ABA'] as const)('does not continue a locally acquired entry after source callback %s retirement', async operation => {
    const h = await fixture();
    h.setCallback(() => {
        if (operation === 'cancel') h.session.cancel();
        if (operation === 'dispose') h.session.dispose();
        if (operation === 'owner-ABA') { h.setOwner(false); h.session.refresh(); h.setOwner(true); }
    });
    try {
        h.session.arm(h.bindings); h.flow.start(); await settle();
        expect(h.session.getSnapshot().phase).toBe(operation === 'owner-ABA' ? 'retired' : (operation === 'dispose' ? 'disposed' : 'idle'));
        expect(h.execute).not.toHaveBeenCalled(); expect(h.flow.isStarted).toBe(false); expect(h.stop).toHaveBeenCalledOnce();
    } finally { h.session.dispose(); h.flow.destroy(); }
});

it('keeps a newer genuine native playback when an older source callback supersedes the attempt', async () => {
    const h = await fixture();
    h.setCallback(() => { h.flow.stop(); h.scenes.currentIndex = 1; h.flow.start(); });
    try {
        h.session.arm(h.bindings); h.flow.start(); await settle();
        expect(h.session.getSnapshot()).toMatchObject({ phase: 'held', target: { selector: { value: 'B' } } });
        expect(h.stop).not.toHaveBeenCalled(); expect(h.execute).not.toHaveBeenCalled();
        expect(h.session.continue()).toBe(true); await settle(); expect(h.execute).toHaveBeenCalledOnce();
        expect(h.execute.mock.calls[0][0].text).toBe('B'); expect(h.logger.error).not.toHaveBeenCalled();
    } finally { h.session.dispose(); h.flow.destroy(); }
});
