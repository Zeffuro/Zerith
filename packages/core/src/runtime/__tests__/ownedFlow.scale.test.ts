/// <reference types="node" />
import { memoryUsage } from 'node:process';
import { describe, expect, it, vi } from 'vitest';

import type { BaseCommand } from '../../types';

import { EventBus } from '../../managers/EventBus';
import { FlowManager } from '../../managers/FlowManager';
import { SceneManager } from '../../managers/SceneManager';
import { SchemaRegistry } from '../../schemas';

describe('live owned Flow capture scaling', () => {
    it.each([250, 2000, 8000])('pins real owned presentations across %i chapter roots', async roots => {
        const script: BaseCommand[] = Array.from({ length: roots }, (_, index) => ({ lineId: `line-${index}`, speaker: 'Guide',
            text: `${index}: Chapter prose with Unicode café. ${'A quiet chapter sentence. '.repeat(3)}`, type: 'dialogue' }));
        const events = new EventBus(); const logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn() };
        const scenes = new SceneManager({ assets: { preloadSceneAssets: async () => {} }, events, logger });
        const heapBefore = memoryUsage().heapUsed;
        let start = performance.now(); scenes.loadOwnedContent({ A: script }); await scenes.jumpToScene('A'); const admissionMs = performance.now() - start;
        const flow = new FlowManager({ events, handlers: new Map(), logger: logger as never, scenes });
        flow.registerHandler({ autoNext: false, execute: () => {}, type: 'dialogue' }); flow.start();
        for (let index = 0; index < 20; index++) await Promise.resolve();
        let handle = flow.captureContinuationCheckpoint(); const initialBytes = flow.continuationCheckpointStats().logicalBytes;
        const heapWorking = memoryUsage().heapUsed;
        const json = vi.spyOn(JSON, 'stringify'); const schema = vi.spyOn(SchemaRegistry, 'getCommandSchema'); const save = vi.spyOn(flow, 'captureSaveContinuation');
        const timings: number[] = [];
        for (let index = 0; index < Math.min(1000, roots); index++) {
            if (index > 0) await flow.playNext();
            start = performance.now(); handle = flow.captureContinuationCheckpoint(); timings.push(performance.now() - start);
        }
        const counts = [json.mock.calls.length, schema.mock.calls.length, save.mock.calls.length]; json.mockRestore(); schema.mockRestore(); save.mockRestore();
        expect(counts).toEqual([0, 0, 0]); expect(flow.continuationCheckpointStats().checkpoints).toBe(128);
        expect(flow.continuationCheckpointStats().logicalBytes - initialBytes).toBeLessThan(100_000);
        const heapAfterCapture = memoryUsage().heapUsed;
        start = performance.now(); const restored = flow.materializeContinuationCheckpoint(handle); const materializeMs = performance.now() - start;
        expect(restored.replay?.command.lineId).toBe(`line-${Math.min(1000, roots) - 1}`);
        expect(restored.provenance?.replay?.origin.kind).toBe('authored'); expect(logger.error).not.toHaveBeenCalled();
        timings.sort((left, right) => left - right);
        console.info('LIVE_OWNED_SCALE', JSON.stringify({ admissionMs: Math.round(admissionMs), captureMedianUs: Math.round(timings[Math.floor(timings.length / 2)] * 1000),
            captureP95Us: Math.round(timings[Math.floor(timings.length * 0.95)] * 1000), distinctPresentations: timings.length,
            heapCaptureObservedKiB: Math.round((heapAfterCapture - heapWorking) / 1024), heapWorkingObservedKiB: Math.round((heapWorking - heapBefore) / 1024),
            materializeMs: Math.round(materializeMs), pool: flow.continuationCheckpointStats(), roots }));
    }, 30_000);
});
