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
async function fixture(boundary?: 'read' | 'write', onWrite?: () => void) {
    const assets = createAssetManagerMock(), audio = createAudioManagerMock(), display = createDisplayManagerMock(), events = new EventBus(), history = new HistoryManager(), logger = createLoggerMock(), state = createStateManagerMock();
    const scenes = new SceneManager({ assets, events, logger });
    scenes.loadOwnedContent({ A: [{ instant: true, lineId: 'one', speaker: '', text: 'One', type: 'dialogue' }] }); await scenes.jumpToScene('A');
    const flow = new FlowManager({ events, handlers: new Map(), logger, scenes });
    const storage = new Map<string, string>();
    const progress = new ReadProgressManager({
        getItem: key => { if (boundary === 'read' && key.endsWith(':authored-v2')) handler.reset(); return storage.get(key); },
        removeItem: key => { storage.delete(key); },
        setItem: (key, value) => { if (boundary === 'write') { handler.reset(); throw new Error('retired'); } onWrite?.(); storage.set(key, value); },
    });
    const handler = new DialogueHandler(assets, {} as never, audio, display, events, flow, history, logger, state, { readProgress: progress, typewriterSpeed: 0 });
    flow.registerHandlers([handler]);
    const settled: unknown[] = []; events.on('flow:presentation_settled', context => { settled.push(context); });
    closers.push(() => flow.destroy());
    return { display, flow, handler, history, logger, progress, scenes, settled, state, storage };
}
async function flush() { for (let index = 0; index < 100; index++) await Promise.resolve(); }


describe('native dialogue settlement', () => {
    it('records a genuine reveal and becomes checkpoint-ready after another pending command finishes', async () => {
        let finish!: () => void;
        const held = new Promise<void>(resolve => { finish = resolve; });
        let running: Promise<void> | undefined;
        const h = await fixture(undefined, () => { running = h.flow.runCommand({ type: 'held-effect' }); });
        h.flow.registerHandlers([{ autoNext: false, execute: () => held, type: 'held-effect' }]);
        h.flow.start(); await flush();
        try {
            expect(h.handler.getReadSnapshot()?.revealed).toBe(true);
            expect(h.flow.currentPresentationSettled).toBe(false); expect(() => h.flow.captureContinuationCheckpoint()).toThrow('settled');
            expect(h.settled).toHaveLength(1);
            finish(); await running; await flush();
            expect(h.flow.currentPresentationSettled).toBe(true); expect(() => h.flow.captureContinuationCheckpoint()).not.toThrow();
        } finally { finish(); await running; }
    });

    it('revokes an already settled native presentation and checkpoint capture after handler reset', async () => {
        const h = await fixture(); h.flow.start(); await flush();
        expect(h.flow.currentPresentationSettled).toBe(true);
        expect(h.flow.captureContinuationCheckpoint()).toBeDefined();
        h.handler.reset();
        expect(h.handler.getReadSnapshot()).toBeUndefined();
        expect(h.flow.currentPresentationSettled).toBe(false);
        expect(() => h.flow.captureContinuationCheckpoint()).toThrow('settled');
        expect(h.progress.getAllAuthored()).toEqual([{ lineId: 'one', unit: { kind: 'scene', name: 'A' } }]);
        expect(h.history.getAll()).toHaveLength(1);
    });

    it('quietly replays a real captured native dialogue while preserving global reads and history', async () => {
        const h = await fixture(); h.flow.start(); await flush();
        const saved = h.flow.captureSaveContinuation();
        const previousStorage = [...h.storage];
        const previousHistory = h.history.serialize();
        expect(h.settled).toHaveLength(1);
        h.flow.stop(); h.handler.reset();
        const prepared = await h.scenes.prepareSaveRestore('A', 0, saved);
        h.scenes.commitSaveRestore(prepared); h.flow.restoreSaveContinuation(saved); h.flow.start(); await flush();
        expect(h.flow.currentPresentationSettled).toBe(true);
        expect(h.flow.captureContinuationCheckpoint()).toBeDefined();
        expect(h.handler.getReadSnapshot()).toMatchObject({ authoredReference: { lineId: 'one', unit: { kind: 'scene', name: 'A' } }, revealed: true, wasRead: true });
        expect(h.history.serialize()).toEqual(previousHistory);
        expect([...h.storage]).toEqual(previousStorage);
        expect(h.settled).toHaveLength(1);
    });

    it('preserves implicit settlement for custom dialogue handlers without a native readiness registration', async () => {
        const assets = createAssetManagerMock(), events = new EventBus(), logger = createLoggerMock();
        const scenes = new SceneManager({ assets, events, logger });
        scenes.loadOwnedContent({ A: [{ lineId: 'custom', speaker: '', text: 'Custom', type: 'dialogue' }] }); await scenes.jumpToScene('A');
        const flow = new FlowManager({ events, handlers: new Map(), logger, scenes });
        const execute = vi.fn(); flow.registerHandlers([{ autoNext: false, execute, type: 'dialogue' }]);
        closers.push(() => flow.destroy()); flow.start(); await flush();
        expect(execute).toHaveBeenCalledOnce(); expect(flow.currentPresentationSettled).toBe(true);
        expect(flow.captureContinuationCheckpoint()).toBeDefined();
    });
});
