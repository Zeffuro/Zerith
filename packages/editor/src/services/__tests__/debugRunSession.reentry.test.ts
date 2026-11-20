import { expect, it, vi } from 'vitest';

import type { BaseCommand, ExecutionContext } from '../../../../core/src/types';
import type { DebugRunBinding, DebugRunHold } from '../debugRunSession';

import { EventBus } from '../../../../core/src/managers/EventBus';
import { FlowManager } from '../../../../core/src/managers/FlowManager';
import { SceneManager } from '../../../../core/src/managers/SceneManager';
import { holdNativeExecutionEntry, isNativeExecutionEntryHoldCurrent } from '../../../../core/src/runtime/executionEntryHold';
import { createDebugRunSession } from '../debugRunSession';
import { buildDebugSourceTargets } from '../debugSourceTargets';

it('a cancelled unpublished A cannot stop a newer genuine held B created by the same source callback', async () => {
    const script = ['A', 'B'].map(lineId => ({ lineId, speaker: '', text: lineId, type: 'dialogue' }));
    const events = new EventBus(), logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn() };
    const scenes = new SceneManager({ assets: { preloadSceneAssets: async () => {} }, events, logger });
    scenes.loadOwnedContent({ A: script }); await scenes.jumpToScene('A');
    const flow = new FlowManager({ events, handlers: new Map(), logger: logger as never, scenes });
    const execute = vi.fn<(command: BaseCommand) => void>(); flow.registerHandler({ autoNext: false, execute, type: 'dialogue' });
    const stop = vi.fn((hold: DebugRunHold, execution: ExecutionContext) => { if (isNativeExecutionEntryHoldCurrent(hold, flow, execution)) flow.stop(); });
    const session = createDebugRunSession({ acquire: execution => holdNativeExecutionEntry(flow, execution),
        current: (hold, execution) => isNativeExecutionEntryHoldCurrent(hold, flow, execution), owns: () => true, stop,
        subscribe: listener => { events.on('flow:execution', listener); return () => { events.off('flow:execution', listener); }; } });
    const index = buildDebugSourceTargets([{ commands: script, kind: 'scene', name: 'A' }]);
    if (index.status !== 'ready') throw new Error('Fixture source targets unavailable.');
    let switched = false;
    const bindings: DebugRunBinding[] = index.targets.map((target, position) => ({ current: () => {
        if (position === 0 && !switched) {
            switched = true; session.cancel(); session.arm(bindings); flow.stop(); scenes.currentIndex = 1; flow.start();
        }
        return true;
    }, target }));
    try {
        session.arm(bindings); flow.start(); for (let index = 0; index < 80; index++) await Promise.resolve();
        expect(session.getSnapshot()).toMatchObject({ phase: 'held', target: { selector: { value: 'B' } } });
        expect(flow.isStarted).toBe(true); expect(stop).not.toHaveBeenCalled(); expect(execute).not.toHaveBeenCalled();
        expect(session.continue()).toBe(true); for (let index = 0; index < 80; index++) await Promise.resolve();
        expect(execute).toHaveBeenCalledOnce(); expect(execute.mock.calls[0][0].text).toBe('B'); expect(logger.error).not.toHaveBeenCalled();
    } finally { session.dispose(); flow.destroy(); }
});

it('latches permanent owner loss first observed while cleaning a superseded unpublished lease', async () => {
    const script = [{ lineId: 'A', speaker: '', text: 'A', type: 'dialogue' }];
    const events = new EventBus(), logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn() };
    const scenes = new SceneManager({ assets: { preloadSceneAssets: async () => {} }, events, logger });
    scenes.loadOwnedContent({ A: script }); await scenes.jumpToScene('A');
    const flow = new FlowManager({ events, handlers: new Map(), logger: logger as never, scenes });
    const execute = vi.fn(); flow.registerHandler({ autoNext: false, execute, type: 'dialogue' });
    let owner = true;
    const session = createDebugRunSession({ acquire: execution => holdNativeExecutionEntry(flow, execution),
        current: (hold, execution) => isNativeExecutionEntryHoldCurrent(hold, flow, execution), owns: () => owner,
        stop: (hold, execution) => { if (isNativeExecutionEntryHoldCurrent(hold, flow, execution)) flow.stop(); },
        subscribe: listener => { events.on('flow:execution', listener); return () => { events.off('flow:execution', listener); }; } });
    const index = buildDebugSourceTargets([{ commands: script, kind: 'scene', name: 'A' }]);
    if (index.status !== 'ready') throw new Error('Fixture source targets unavailable.');
    const bindings: DebugRunBinding[] = index.targets.map(target => ({ current: () => {
        session.arm([]); owner = false; return true;
    }, target }));
    try {
        session.arm(bindings); flow.start(); for (let index = 0; index < 80; index++) await Promise.resolve();
        expect(execute).not.toHaveBeenCalled(); expect(flow.isStarted).toBe(false);
        owner = true;
        expect(session.arm(bindings)).toBe(false); expect(session.getSnapshot().phase).toBe('retired');
    } finally { session.dispose(); flow.destroy(); }
});
