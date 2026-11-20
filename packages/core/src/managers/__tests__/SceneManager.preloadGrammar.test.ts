import { describe, expect, it, vi } from 'vitest';

import type { BaseCommand } from '../../types';
import type { FlowContinuation } from '../flowContinuation';

import { sourceFingerprint } from '../flowContinuation';
import { SceneManager } from '../SceneManager';

function fixture(script: BaseCommand[]) {
    const preload = vi.fn<(commands: BaseCommand[]) => Promise<void>>().mockResolvedValue();
    const scenes = new SceneManager({ assets: { preloadSceneAssets: preload }, events: { emit: vi.fn() }, logger: { error: vi.fn() } });
    scenes.loadScenes({ A: script });
    return { preload, scenes };
}

describe('known-grammar restore template preload', () => {
    it('keeps null, fake calls and invalid loop-shaped data in unknown plugin payloads opaque', async () => {
        const opaque: BaseCommand = { body: [{ from: 0, step: 0, to: 4, type: 'for' }], commands: [JSON.parse('null') as unknown, { name: 'fake', type: 'call' }],
            lineId: 'opaque-雪', onTrue: [{ name: 'fake', type: 'call' }], options: [{ commands: [{ name: 'fake', type: 'call' }], label: 'opaque' }], type: 'plugin.opaque' };
        const context = fixture([opaque]); context.scenes.registerTemplate('fake', [{ assetUrl: 'should-not-preload.png', type: 'background' }]);
        const prepared = await context.scenes.prepareSaveRestore('A', 0);
        expect(context.preload).toHaveBeenCalledExactlyOnceWith([opaque], { strict: true });
        expect(prepared.runtimeScript[0].command).toEqual(opaque); expect(context.scenes.currentSceneName).toBe('');
    });

    it('still preloads real calls under each known container and recursive macros once', async () => {
        const script: BaseCommand[] = [{ commands: [{ onTrue: [{ body: [{ body: [{ options: [{ commands: [{ name: 'real', type: 'call' }], label: 'Pick' }], type: 'choice' }], maxIterations: 2, type: 'while' }], from: 0, to: 1, type: 'for' }], type: 'if' }], type: 'block' }];
        const context = fixture(script);
        const real = [{ assetUrl: 'real.png', type: 'background' }, { name: 'real', type: 'call' }];
        context.scenes.registerTemplate('real', real); await context.scenes.prepareSaveRestore('A', 0);
        expect(context.preload).toHaveBeenCalledExactlyOnceWith([...script, ...real], { strict: true });
    });

    it.each(['eager loop', 'command count', 'aggregate bytes'] as const)('keeps primary %s refusal before preload', async kind => {
        const script: BaseCommand[] = kind === 'eager loop' ? [{ body: [{ type: 'plugin.opaque' }], from: 0, to: 100_000, type: 'for' }] : [{ type: 'plugin.opaque' }];
        const context = fixture(script);
        const input: FlowContinuation = { injectedCommands: [], nextIndex: 0, runtimeScript: script.map((command, originalIndex) => ({ command, kind: 'original', originalIndex })), sourceFingerprint: sourceFingerprint(script, []) };
        if (kind === 'command count') input.injectedCommands = Array.from({ length: 50_001 }, () => ({ type: 'plugin.opaque' }));
        if (kind === 'aggregate bytes') input.injectedCommands = [{ payload: 'x'.repeat(4 * 1024 * 1024), type: 'plugin.opaque' }];
        await expect(context.scenes.prepareSaveRestore('A', 0, input)).rejects.toThrow('invalid'); expect(context.preload).not.toHaveBeenCalled();
    });
});
