import { describe, expect, it, vi } from 'vitest';

import type { BaseCommand } from '../../types';

import { CallHandler } from '../../handlers/CallHandler';
import { EventBus } from '../../managers/EventBus';
import { FlowManager } from '../../managers/FlowManager';
import { SceneManager } from '../../managers/SceneManager';
import { SchemaRegistry } from '../../schemas';
import { OwnedContinuationCheckpoints } from '../ownedCheckpointPool';
import { OwnedContentCatalog } from '../ownedContent';
import { admitOwnedContinuation } from '../ownedContinuation';

describe('owned continuation prerequisite scaling', () => {
    it.each([250, 2000, 8000])('captures shared owned checkpoints for %i chapter roots', async roots => {
        const scripts: Record<string, BaseCommand[]> = { A: [{ name: 'pending', type: 'call' }, ...Array.from({ length: roots }, (_, index) => ({ lineId: `line-${index}`, speaker: 'Guide',
            text: `${index}: Chapter prose with Unicode café. ${'A quiet chapter sentence. '.repeat(3)}`, type: 'dialogue' }))] };
        const macros = { pending: [{ lineId: 'shared', speaker: '', text: 'held', type: 'dialogue' }, { lineId: 'shared', speaker: '', text: 'tail', type: 'dialogue' }] };
        let start = performance.now(); const catalog = new OwnedContentCatalog(scripts, macros); const catalogMs = performance.now() - start;
        const events = new EventBus(); const logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn() };
        const scenes = new SceneManager({ assets: { preloadSceneAssets: async () => {} }, events, logger }); scenes.loadScenes(scripts);
        scenes.registerTemplate('pending', macros.pending); await scenes.jumpToScene('A');
        const flow = new FlowManager({ events, handlers: new Map(), logger: logger as never, scenes });
        flow.registerHandlers([new CallHandler(logger as never, scenes, flow), { autoNext: false, execute: () => {}, type: 'dialogue' }]);
        flow.start(); for (let index = 0; index < 30; index++) await Promise.resolve();
        start = performance.now(); const primary = flow.captureSaveContinuation(); const explicitSaveMs = performance.now() - start;
        start = performance.now(); const admission = admitOwnedContinuation(catalog, 'A', primary); const admissionMs = performance.now() - start;
        const pool = new OwnedContinuationCheckpoints(catalog); pool.capture(admission); const initialBytes = pool.stats.logicalBytes;
        const json = vi.spyOn(JSON, 'stringify'); const schema = vi.spyOn(SchemaRegistry, 'getCommandSchema'); const fullSave = vi.spyOn(flow, 'captureSaveContinuation');
        const timings: number[] = []; let handle = pool.capture(admission);
        for (let index = 0; index < 1000; index++) { start = performance.now(); handle = pool.capture(admission); timings.push(performance.now() - start); }
        const counts = { fullSave: fullSave.mock.calls.length, json: json.mock.calls.length, schema: schema.mock.calls.length };
        json.mockRestore(); schema.mockRestore(); fullSave.mockRestore();
        expect(counts).toEqual({ fullSave: 0, json: 0, schema: 0 }); expect(pool.stats.checkpoints).toBe(128); expect(pool.stats.logicalBytes).toBe(initialBytes);
        start = performance.now(); const restored = pool.materialize(handle); const materializeMs = performance.now() - start;
        expect(restored.provenance?.replay?.origin).toMatchObject({ address: { unit: { kind: 'macro', name: 'pending' } }, kind: 'authored' });
        timings.sort((left, right) => left - right);
        console.info('OWNED_SCALE', JSON.stringify({ admissionMs: Math.round(admissionMs), captureMedianUs: Math.round(timings[500] * 1000), captureP95Us: Math.round(timings[950] * 1000),
            catalogMs: Math.round(catalogMs), explicitSaveMs: Math.round(explicitSaveMs), materializeMs: Math.round(materializeMs), pool: pool.stats, roots }));
    }, 30_000);
});
