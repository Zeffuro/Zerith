import { expect, it, vi } from 'vitest';

import type { ExecutionEntryHold } from '../../runtime/executionEntryHold';

import { holdNativeExecutionEntry } from '../../runtime/executionEntryHold';
import { SchemaRegistry } from '../../schemas';
import { EventBus } from '../EventBus';
import { FlowManager } from '../FlowManager';
import { SceneManager } from '../SceneManager';

async function fixture() {
    const events = new EventBus(), logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn() };
    const gates: (() => void)[] = []; let delayed = false;
    const scenes = new SceneManager({ assets: { preloadSceneAssets: () => delayed ? new Promise<void>(resolve => { gates.push(resolve); }) : Promise.resolve() }, events, logger });
    scenes.loadOwnedContent({ A: [{ duration: 0, type: 'wait' }], B: [{ duration: 1, type: 'wait' }] }); await scenes.jumpToScene('A');
    const flow = new FlowManager({ events, handlers: new Map(), logger: logger as never, scenes });
    const execute = vi.fn(); flow.registerHandler({ autoNext: false, execute, type: 'wait' });
    const holds: ExecutionEntryHold[] = [];
    events.on('flow:execution', execution => { const hold = holdNativeExecutionEntry(flow, execution); if (hold) holds.push(hold); });
    return { delay: () => { delayed = true; }, events, execute, flow, gates, holds, logger, scenes };
}
async function settle() { for (let index = 0; index < 80; index++) await Promise.resolve(); }

it.each(['schema', 'first-owner', 'cancel-callback'] as const)('preserves newer native navigation started during %s with the same external owner', async phase => {
    const h = await fixture(); const schema = SchemaRegistry.get('wait')!; const catalog = h.scenes.getOwnedContent();
    const pending: Promise<void>[] = []; let once = true;
    const navigate = () => { if (once) { once = false; pending.push(h.scenes.jumpToScene('B')); } };
    h.delay();
    if (phase === 'schema') SchemaRegistry.register('wait', schema.refine(() => { navigate(); return true; }));
    if (phase === 'cancel-callback') { pending.push(h.scenes.jumpToScene('A')); h.events.once('scene:loaded', navigate); }
    try {
        expect(() => h.scenes.loadOwnedContent({ Replacement: [{ duration: 2, type: 'wait' }] }, {}, () => {
            if (phase === 'first-owner') navigate(); return true;
        })).toThrow();
        expect(h.scenes.getOwnedContent()).toBe(catalog); expect(h.scenes.hasScene('Replacement')).toBe(false);
        for (const resolve of h.gates) resolve();
        const settled = await Promise.allSettled(pending);
        expect(settled.every(result => result.status === 'fulfilled')).toBe(true);
        expect(h.scenes.currentSceneName).toBe('B'); h.flow.start(); await settle();
        expect(h.holds).toHaveLength(1); expect(h.holds[0].current()).toBe(true); expect(h.execute).not.toHaveBeenCalled();
        h.holds[0].release(); await settle(); expect(h.execute).toHaveBeenCalledOnce(); expect(h.logger.error).not.toHaveBeenCalled();
    } finally {
        for (const resolve of h.gates) resolve(); await Promise.allSettled(pending);
        SchemaRegistry.register('wait', schema); h.flow.destroy();
    }
});
