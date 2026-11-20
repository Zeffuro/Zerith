import { expect, it, vi } from 'vitest';

import { SchemaRegistry } from '../../schemas';
import { EventBus } from '../EventBus';
import { SceneManager } from '../SceneManager';

it('does not publish a newly invalid catalog after a native cancellation callback changes registered schemas', async () => {
    const events = new EventBus(), logger = { error: vi.fn(), warn: vi.fn() };
    let delayed = false, resolve!: () => void;
    const scenes = new SceneManager({ assets: { preloadSceneAssets: () => delayed ? new Promise<void>(done => { resolve = done; }) : Promise.resolve() }, events, logger });
    const command = { duration: 0, type: 'wait' };
    scenes.loadOwnedContent({ A: [command] }); await scenes.jumpToScene('A');
    const original = SchemaRegistry.get('wait')!;
    delayed = true; const pending = scenes.jumpToScene('A');
    events.once('scene:loaded', () => { SchemaRegistry.register('wait', original.refine(() => false)); });
    try {
        let rejected = false;
        try { scenes.loadOwnedContent({ Replacement: [command] }); } catch { rejected = true; }
        expect({ installed: scenes.hasScene('Replacement'), rejected, valid: SchemaRegistry.getCommandSchema().safeParse(command).success })
            .toEqual({ installed: false, rejected: true, valid: false });
    } finally { SchemaRegistry.register('wait', original); resolve(); await pending; }
});

it('freshly checks a mutable schema condition changed by scene cancellation without a registry revision', async () => {
    const events = new EventBus(), logger = { error: vi.fn(), warn: vi.fn() };
    let delayed = false, resolve!: () => void, valid = true;
    const original = SchemaRegistry.get('wait')!;
    SchemaRegistry.register('wait', original.refine(() => valid));
    const scenes = new SceneManager({ assets: { preloadSceneAssets: () => delayed ? new Promise<void>(done => { resolve = done; }) : Promise.resolve() }, events, logger });
    const command = { duration: 0, type: 'wait' };
    scenes.loadOwnedContent({ A: [command] }); await scenes.jumpToScene('A');
    delayed = true; const pending = scenes.jumpToScene('A'), revision = SchemaRegistry.revision;
    events.once('scene:loaded', () => { valid = false; });
    try {
        expect(() => scenes.loadOwnedContent({ Replacement: [command] })).toThrow();
        expect(SchemaRegistry.revision).toBe(revision); expect(scenes.hasScene('Replacement')).toBe(false);
    } finally { SchemaRegistry.register('wait', original); resolve(); await pending; }
});
