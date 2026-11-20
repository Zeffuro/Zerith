import { describe, expect, it, vi } from 'vitest';

import type { BaseCommand } from '../../types';

import { CallHandler } from '../../handlers/CallHandler';
import { EventBus } from '../EventBus';
import { FlowManager } from '../FlowManager';
import { SceneManager } from '../SceneManager';

describe('chapter provenance save budgets', () => {
    it.each([2000, 8000].flatMap(roots => ['dialogue', 'choice'].map(presentation => ({ presentation, roots }))))('captures $roots roots at a pending macro $presentation', async ({ presentation, roots }) => {
        const events = new EventBus();
        const logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn() };
        const scenes = new SceneManager({ assets: { preloadSceneAssets: async () => {} }, events, logger });
        const commands: BaseCommand[] = [{ name: 'pending', type: 'call' }, ...Array.from({ length: roots }, (_, index) => ({ lineId: `line-${index}`, speaker: 'Guide',
            text: `${index}: Chapter prose with Unicode café. ${'A quiet chapter sentence. '.repeat(3)}`, type: 'dialogue' }))];
        scenes.loadScenes({ A: commands });
        scenes.registerTemplate('pending', presentation === 'dialogue' ? [{ lineId: 'macro-line', speaker: 'Guide', text: 'Pending macro', type: 'dialogue' }]
            : [{ options: [{ commands: [{ name: 'inner', type: 'call' }], label: 'Continue' }], type: 'choice' }]);
        scenes.registerTemplate('inner', [{ speaker: '', text: 'Selected', type: 'dialogue' }]);
        await scenes.jumpToScene('A');
        const flow = new FlowManager({ events, handlers: new Map(), logger: logger as never, scenes });
        flow.registerHandlers([new CallHandler(logger as never, scenes, flow), { autoNext: false, execute: () => {}, type: 'dialogue' },
            { autoNext: false, execute: () => {}, type: 'choice' }]);
        flow.start(); for (let index = 0; index < 20; index++) await Promise.resolve();
        const start = performance.now();
        const saved = flow.captureSaveContinuation();
        const elapsedMs = Math.round(performance.now() - start);
        const primary = { ...saved }; delete primary.provenance;
        expect(saved.provenance).toBeDefined();
        flow.stop();
        const restoreStart = performance.now();
        const prepared = await scenes.prepareSaveRestore('A', 0, saved);
        scenes.commitSaveRestore(prepared); flow.restoreSaveContinuation(saved); flow.start();
        for (let index = 0; index < 20; index++) await Promise.resolve();
        const restoreMs = Math.round(performance.now() - restoreStart);
        expect(flow.currentPresentationContext?.provenance.origin).toMatchObject({ address: { unit: { kind: 'macro', name: 'pending' } }, kind: 'authored' });
        expect(logger.warn).not.toHaveBeenCalled();
        console.info('PROVENANCE_SCALE', JSON.stringify({ elapsedMs, fallback: logger.warn.mock.calls.map(call => String(call[0])), packetBytes: new TextEncoder().encode(JSON.stringify(saved)).length, presentation,
            primaryBytes: new TextEncoder().encode(JSON.stringify(primary)).length, restoreMs, roots, sidecarRetained: saved.provenance !== undefined }));
        expect(saved.replay?.kind).toBe(presentation);
    }, 20_000);
});
