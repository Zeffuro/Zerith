import { expect, it, vi } from 'vitest';

import type { EngineDeps } from '../Engine';

import { Engine } from '../Engine';
import { EventBus } from '../managers/EventBus';
import { FlowManager } from '../managers/FlowManager';
import { SceneManager } from '../managers/SceneManager';

async function fixture() {
    const events = new EventBus(), logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn() };
    const scenes = new SceneManager({ assets: { preloadSceneAssets: async () => {} }, events, logger });
    scenes.loadOwnedContent({ A: [{ duration: 0, type: 'wait' }, { duration: 1, type: 'wait' }, { duration: 2, type: 'wait' }] });
    await scenes.jumpToScene('A');
    const flow = new FlowManager({ events, handlers: new Map(), logger: logger as never, scenes });
    const execute = vi.fn(); flow.registerHandler({ autoNext: false, execute, type: 'wait' });
    const released: number[] = []; let acquired = 0, onRelease: (() => void) | undefined;
    const pauseVoiceLines = vi.fn(() => {
        const id = acquired++;
        return () => { released.push(id); onRelease?.(); };
    });
    const engine = new Engine({}, { audio: { pauseVoiceLines }, events, flow, scenes } as unknown as EngineDeps);
    flow.start(); await settle(); engine.pause();
    return { engine, execute, flow, pauseVoiceLines, released, setRelease(callback: () => void) { onRelease = callback; } };
}
async function settle() { for (let index = 0; index < 50; index++) await Promise.resolve(); }

it('refuses an already stale owner without releasing voice or resuming native Flow', async () => {
    const h = await fixture();
    try {
        h.engine.resume(() => false); await settle();
        expect(h.released).toEqual([]); expect(h.flow.isPaused).toBe(true); expect(h.execute).toHaveBeenCalledTimes(1);
        h.engine.resume(); await settle(); expect(h.released).toEqual([0]); expect(h.flow.isPaused).toBe(false);
    } finally { h.flow.destroy(); }
});

it('does not read a replaced Flow resume accessor after voice cleanup changes ownership', async () => {
    const h = await fixture(), descriptor = Object.getOwnPropertyDescriptor(h.flow, 'resume');
    const resume = vi.fn(), read = vi.fn(() => resume); let owns = true;
    h.setRelease(() => { owns = false; Object.defineProperty(h.flow, 'resume', { configurable: true, get: read }); });
    try {
        h.engine.resume(() => owns); expect(read).not.toHaveBeenCalled(); expect(resume).not.toHaveBeenCalled();
        expect(h.flow.isPaused).toBe(true);
    } finally { if (descriptor) Object.defineProperty(h.flow, 'resume', descriptor); else Reflect.deleteProperty(h.flow, 'resume'); h.flow.destroy(); }
});

it('preserves a generic foreign suspension while explicitly continuing the manual pause', async () => {
    const h = await fixture(), release = h.flow.acquireSuspension();
    try {
        h.engine.resume(() => true); await settle(); expect(h.flow.isPaused).toBe(false); expect(h.execute).toHaveBeenCalledTimes(1);
        release(); await settle(); expect(h.execute).toHaveBeenCalledTimes(2); expect(h.released).toEqual([0]);
    } finally { release(); h.flow.destroy(); }
});

it('does not release the old voice lease twice during nested resume reentry', async () => {
    const h = await fixture();
    h.setRelease(() => { h.setRelease(() => {}); h.engine.resume(); });
    try {
        h.engine.resume(); await settle(); expect(h.released).toEqual([0]); expect(h.flow.isPaused).toBe(false);
    } finally { h.flow.destroy(); }
});

it('does not resume a newer native run or erase its pause lease after audio-release reentry', async () => {
    const h = await fixture(); let owns = true;
    h.setRelease(() => {
        h.setRelease(() => {}); owns = false;
        h.flow.stop(); h.flow.start(); h.engine.pause();
    });
    try {
        h.engine.resume(() => owns); await settle();
        expect(h.flow.isPaused).toBe(true); expect(h.pauseVoiceLines).toHaveBeenCalledTimes(2); expect(h.released).toEqual([0]);
        h.engine.resume(); await settle(); expect(h.released).toEqual([0, 1]); expect(h.flow.isPaused).toBe(false);
    } finally { h.flow.destroy(); }
});

it('default resume preserves a newly acquired voice lease created by release reentry', async () => {
    const h = await fixture();
    h.setRelease(() => { h.setRelease(() => {}); h.engine.pause(); });
    try {
        h.engine.resume(); await settle(); expect(h.flow.isPaused).toBe(false); expect(h.pauseVoiceLines).toHaveBeenCalledTimes(2);
        expect(h.released).toEqual([0]); h.engine.resume(); expect(h.released).toEqual([0, 1]);
    } finally { h.flow.destroy(); }
});
