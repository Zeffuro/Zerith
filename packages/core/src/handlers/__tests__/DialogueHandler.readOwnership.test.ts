import { afterEach, describe, expect, it, vi } from 'vitest';

import { DialogueHandler } from '../../handlers/DialogueHandler';
import { EventBus } from '../../managers/EventBus';
import { FlowManager } from '../../managers/FlowManager';
import { HistoryManager } from '../../managers/HistoryManager';
import { ReadProgressManager } from '../../managers/ReadProgressManager';
import { SceneManager } from '../../managers/SceneManager';
import { createAssetManagerMock, createAudioManagerMock, createDisplayManagerMock, createLoggerMock, createStateManagerMock } from '../../test-utils/audioHarness';

const closers: (() => void)[] = [];
afterEach(() => { for (const close of closers.splice(0)) close(); vi.restoreAllMocks(); });
async function fixture(boundary?: 'read' | 'write') {
    const assets = createAssetManagerMock(), audio = createAudioManagerMock(), display = createDisplayManagerMock(), events = new EventBus(), history = new HistoryManager(), logger = createLoggerMock(), state = createStateManagerMock();
    const scenes = new SceneManager({ assets, events, logger });
    scenes.loadOwnedContent({ A: [{ instant: true, lineId: 'one', speaker: '', text: 'One', type: 'dialogue' }] }); await scenes.jumpToScene('A');
    const flow = new FlowManager({ events, handlers: new Map(), logger, scenes });
    const storage = new Map<string, string>();
    const progress = new ReadProgressManager({
        getItem: key => { if (boundary === 'read' && key.endsWith(':authored-v2')) handler.reset(); return storage.get(key); },
        removeItem: key => { storage.delete(key); },
        setItem: (key, value) => { if (boundary === 'write') { handler.reset(); throw new Error('retired'); } storage.set(key, value); },
    });
    const handler = new DialogueHandler(assets, {} as never, audio, display, events, flow, history, logger, state, { readProgress: progress, typewriterSpeed: 0 });
    flow.registerHandlers([handler]);
    const settled: unknown[] = []; events.on('flow:presentation_settled', context => { settled.push(context); });
    closers.push(() => flow.destroy());
    return { display, flow, handler, history, logger, progress, settled, state, storage };
}
async function flush() { for (let index = 0; index < 100; index++) await Promise.resolve(); }

describe('native dialogue read ownership', () => {
    it('genuine native execution writes only authored evidence with matching history metadata', async () => {
        const h = await fixture(); h.flow.start(); await flush();
        expect(h.progress.getAll()).toEqual([]);
        expect(h.progress.getAllAuthored()).toEqual([{ lineId: 'one', unit: { kind: 'scene', name: 'A' } }]);
        expect(h.history.getAll()[0].readState).toEqual({ lineId: 'one', unit: { kind: 'scene', name: 'A' }, wasRead: false });
        expect(h.flow.currentPresentationSettled).toBe(true);
    });

    it.each(['read', 'write'] as const)('does not settle a native presentation cancelled by a %s callback reset', async boundary => {
        const h = await fixture(boundary); h.flow.start(); await flush();
        expect(h.handler.getReadSnapshot()).toBeUndefined();
        expect(h.progress.getAllAuthored()).toEqual([]);
        expect(h.settled).toEqual([]);
        let capturable = false;
        try { h.flow.captureContinuationCheckpoint(); capturable = true; } catch { /* Cancelled native presentations cannot be captured. */ }
        expect(capturable).toBe(false);
        expect(h.flow.currentPresentationSettled).toBe(false);
    });

    it('does not evaluate an inherited unit getter when serializing a legacy history entry', () => {
        const history = new HistoryManager(); history.push('Narrator', 'Legacy', { lineId: 'old', namespace: 'A', wasRead: true });
        const previous = Object.getOwnPropertyDescriptor(Object.prototype, 'unit');
        const getter = vi.fn(() => { throw new Error('Inherited unit invoked'); });
        let failure: unknown;
        Object.defineProperty(Object.prototype, 'unit', { configurable: true, get: getter });
        try { history.serialize(); } catch (error) { failure = error; }
        finally { if (previous) Object.defineProperty(Object.prototype, 'unit', previous); else Reflect.deleteProperty(Object.prototype, 'unit'); }
        expect(failure).toBeUndefined(); expect(getter).not.toHaveBeenCalled();
    });
});
