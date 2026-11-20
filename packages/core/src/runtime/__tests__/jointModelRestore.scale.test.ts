import { describe, expect, it, vi } from 'vitest';

import type { BaseCommand } from '../../types';

import { EventBus } from '../../managers/EventBus';
import { FlowManager } from '../../managers/FlowManager';
import { SceneManager } from '../../managers/SceneManager';
import { SchemaRegistry } from '../../schemas';
import { commitJointModelRestore, prepareJointModelRestore } from '../jointModelRestore';

describe('explicit joint model restore cost', () => {
    it.each([250, 2000, 8000])('freshly validates %i owned chapter roots before model adoption', async roots => {
        const script: BaseCommand[] = Array.from({ length: roots }, (_, index) => ({ lineId: `line-${index}`, speaker: 'Guide',
            text: `${index}: Chapter prose café. ${'A quiet sentence. '.repeat(4)}`, type: 'dialogue' }));
        const events = new EventBus(), logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn() };
        const scenes = new SceneManager({ assets: { preloadSceneAssets: async () => {} }, events, logger });
        scenes.loadOwnedContent({ A: script }); await scenes.jumpToScene('A');
        const flow = new FlowManager({ events, handlers: new Map(), logger: logger as never, scenes });
        const execute = vi.fn(); flow.registerHandler({ autoNext: false, execute, type: 'dialogue' }); flow.start();
        for (let index = 0; index < 30; index++) await Promise.resolve();
        const saved = flow.captureSaveContinuation(); let start = performance.now();
        const original = SchemaRegistry.get('dialogue')!; let schemaChecks = 0;
        SchemaRegistry.register('dialogue', original.refine(() => { schemaChecks++; return true; }));
        try {
            const plan = await prepareJointModelRestore(scenes, flow, 'A', 0, saved); const prepareMs = performance.now() - start;
            execute.mockClear(); schemaChecks = 0; const notifications = vi.spyOn(events, 'emit');
            start = performance.now(); commitJointModelRestore(scenes, flow, plan); const commitMs = performance.now() - start;
            const commitSchemaChecks = schemaChecks;
            expect(commitSchemaChecks).toBeGreaterThanOrEqual(roots); expect(execute).not.toHaveBeenCalled(); expect(notifications).not.toHaveBeenCalled(); notifications.mockRestore();
            expect(flow.currentPresentationContext).toBeUndefined(); await flow.playNext();
            expect(flow.currentPresentationContext?.provenance.origin.kind).toBe('authored');
            expect(flow.captureSaveContinuation().replay?.command.lineId).toBe('line-0'); expect(logger.error).not.toHaveBeenCalled();
            console.info('JOINT_MODEL_SCALE', JSON.stringify({ commitMs: Math.round(commitMs), commitSchemaChecks, prepareMs: Math.round(prepareMs), roots }));
        } finally { SchemaRegistry.register('dialogue', original); flow.stop(); }
    }, 30_000);
});
