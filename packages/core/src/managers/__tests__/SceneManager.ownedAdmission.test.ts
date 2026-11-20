import { expect, it, vi } from 'vitest';

import type { ExecutionEntryHold } from '../../runtime/executionEntryHold';
import type { BaseCommand } from '../../types';

import { holdNativeExecutionEntry } from '../../runtime/executionEntryHold';
import { SchemaRegistry } from '../../schemas';
import { EventBus } from '../EventBus';
import { FlowManager } from '../FlowManager';
import { SceneManager } from '../SceneManager';

const noPreload = async () => {};
async function fixture() {
    const events = new EventBus(), logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn() };
    let preload: () => Promise<void> = noPreload;
    const scenes = new SceneManager({ assets: { preloadSceneAssets: () => preload() }, events, logger });
    scenes.loadOwnedContent({ A: [{ duration: 0, type: 'wait' }, { duration: 1, type: 'wait' }] }); await scenes.jumpToScene('A');
    const flow = new FlowManager({ events, handlers: new Map(), logger: logger as never, scenes });
    const execute = vi.fn<(command: BaseCommand) => void>(); flow.registerHandler({ autoNext: false, execute, type: 'wait' });
    const holds: ExecutionEntryHold[] = [];
    events.on('flow:execution', context => { const hold = holdNativeExecutionEntry(flow, context); if (hold) holds.push(hold); });
    return { events, execute, flow, holds, logger, scenes, setPreload: (next: () => Promise<void>) => { preload = next; } };
}
async function settle() { for (let index = 0; index < 80; index++) await Promise.resolve(); }

it('refuses an already cancelled source admission without retiring a genuine held entry', async () => {
    const h = await fixture();
    try {
        h.flow.start(); await settle(); const catalog = h.scenes.getOwnedContent();
        expect(() => h.scenes.loadOwnedContent({ B: [] }, {}, () => false)).toThrow('admission owner changed');
        expect(h.scenes.getOwnedContent()).toBe(catalog); expect(h.holds[0].current()).toBe(true); expect(h.execute).not.toHaveBeenCalled();
        h.holds[0].release(); await settle(); expect(h.execute).toHaveBeenCalledOnce();
    } finally { h.flow.destroy(); }
});

it('keeps newer native playback and its catalog when a schema callback cancels old source admission', async () => {
    const schema = SchemaRegistry.get('wait')!; let action: (() => void) | undefined;
    SchemaRegistry.register('wait', schema.refine(() => { const run = action; action = undefined; run?.(); return true; }));
    const h = await fixture(); let owner = true;
    try {
        h.flow.start(); await settle(); const catalog = h.scenes.getOwnedContent();
        action = () => { owner = false; h.flow.stop(); h.scenes.currentIndex = 1; h.flow.start(); };
        expect(() => h.scenes.loadOwnedContent({ Replacement: [{ duration: 2, type: 'wait' }] }, {}, () => owner)).toThrow('changed during owned admission');
        await settle(); expect(h.scenes.getOwnedContent()).toBe(catalog); expect(h.scenes.readAuthoredUnit({ kind: 'scene', name: 'Replacement' })).toBeUndefined();
        expect(h.holds).toHaveLength(2); expect(h.holds[0].current()).toBe(false); expect(h.holds[1].current()).toBe(true); expect(h.execute).not.toHaveBeenCalled();
        h.holds[1].release(); await settle(); expect(h.execute).toHaveBeenCalledOnce(); expect(h.execute.mock.calls[0][0].duration).toBe(1); expect(h.logger.error).not.toHaveBeenCalled();
    } finally { h.flow.destroy(); SchemaRegistry.register('wait', schema); }
});

it('does not overwrite source admitted reentrantly by the ownership callback', async () => {
    const h = await fixture(); let once = true;
    try {
        expect(() => h.scenes.loadOwnedContent({ Old: [] }, {}, () => {
            if (once) { once = false; h.scenes.loadOwnedContent({ New: [] }); }
            return true;
        })).toThrow('admission owner changed');
        expect(h.scenes.hasScene('New')).toBe(true); expect(h.scenes.hasScene('Old')).toBe(false);
    } finally { h.flow.destroy(); }
});

it('fences ownership lost in native scene-load cancellation callbacks before publishing the new catalog', async () => {
    const h = await fixture(); let owner = true, resolve!: () => void;
    h.setPreload(() => new Promise<void>(done => { resolve = done; }));
    const catalog = h.scenes.getOwnedContent(), pending = h.scenes.jumpToScene('A');
    h.events.once('scene:loaded', () => { owner = false; });
    try {
        expect(() => h.scenes.loadOwnedContent({ Old: [] }, {}, () => owner)).toThrow('changed during owned admission');
        expect(h.scenes.getOwnedContent()).toBe(catalog); expect(h.scenes.hasScene('Old')).toBe(false);
    } finally { resolve(); await pending; h.flow.destroy(); }
});

it('does not invoke a replaced catalog close callback during native owned publication', async () => {
    const h = await fixture(); const catalog = h.scenes.getOwnedContent()!, close = vi.fn();
    Object.defineProperty(catalog, 'close', { configurable: true, value: close });
    try {
        h.scenes.loadOwnedContent({ New: [] }); expect(close).not.toHaveBeenCalled(); expect(h.scenes.hasScene('New')).toBe(true);
        expect(() => catalog.entries('scene')).toThrow('closed');
    } finally { h.flow.destroy(); }
});
