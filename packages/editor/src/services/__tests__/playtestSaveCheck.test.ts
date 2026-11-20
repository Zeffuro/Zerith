import type { SceneMap } from '@zeffuro/zerith-core';
import type { MockInstance } from 'vitest';

import { DisplayManager, SaveManager } from '@zeffuro/zerith-core';
import { Assets, Texture } from 'pixi.js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { PlaytestScenario } from '../playtests/playtestModel';

import { checkPlaytestSave } from '../playtests/playtestSaveCheck';

const fakes = vi.hoisted(() => ({ dispose: vi.fn(), loadProject: vi.fn(), readManifest: vi.fn(), resolveAsset: vi.fn() }));
vi.mock('@pixi/sound', async () => {
    const { createPixiSoundMock } = await import('../../../../core/src/test-utils/pixiSoundMock');
    return { sound: createPixiSoundMock() };
});
vi.mock('../../store/project/projectPreparation', async importOriginal => ({
    ...await importOriginal<typeof import('../../store/project/projectPreparation')>(),
    loadProjectManifest: fakes.loadProject,
}));
vi.mock('../fs', () => ({ fsReadTextFile: fakes.readManifest }));
vi.mock('../runtime/assetUrls', () => ({ createIsolatedProjectAssetResolver: () => ({ dispose: fakes.dispose, resolve: fakes.resolveAsset }) }));

const scenario: PlaytestScenario = {
    choices: [], expectedState: {}, id: 'seeded', index: 0, inventory: ['ticket'], name: 'Seeded route', scene: 'intro', state: { trust: 2 },
};
let initializeDisplay: MockInstance<DisplayManager['init']>;

beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal('addEventListener', vi.fn());
    vi.stubGlobal('removeEventListener', vi.fn());
    vi.stubGlobal('document', { createElement: () => ({ addEventListener: vi.fn(), removeEventListener: vi.fn() }) });
    vi.stubGlobal('navigator', { getGamepads: () => [] });
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => setTimeout(() => callback(performance.now()), 0));
    vi.stubGlobal('cancelAnimationFrame', clearTimeout);
    initializeDisplay = vi.spyOn(DisplayManager.prototype, 'init').mockResolvedValue();
});

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

it('restores a native choice with saved state, inventory and its injected tail', async () => {
    fixture({ different: [{ options: [{ label: 'Different' }], type: 'choice' }], intro: [{ commands: [
        { options: [
            { commands: [{ to: 'different', type: 'jump' }], label: 'Same' },
            { commands: [{ key: 'selected', type: 'set', value: true }], label: 'Same' },
        ], type: 'choice' },
        { options: [{ label: 'Continue {trust}' }], type: 'choice' },
        { key: 'after', type: 'set', value: true },
    ], type: 'block' }] });
    await expect(checkPlaytestSave('/project', { ...scenario, choices: [1] }, new AbortController().signal))
        .resolves.toEqual({ presentation: 'choice', scene: 'intro' });
    expect(fakes.dispose).toHaveBeenCalledOnce();
    expect(globalThis.removeEventListener).toHaveBeenCalledWith('keydown', expect.any(Function));
});

it('restores unnamed narration after a selected branch jumps to another scene', async () => {
    fixture({
        ending: [{ instant: true, speaker: '', text: 'Selected ending', type: 'dialogue' }],
        intro: [{ options: [
            { commands: [{ to: 'other', type: 'jump' }], label: 'Same' },
            { commands: [{ key: 'branch', type: 'set', value: 'ending' }, { to: 'ending', type: 'jump' }], label: 'Same' },
        ], type: 'choice' }],
        other: [{ instant: true, speaker: '', text: 'Other ending', type: 'dialogue' }],
    });
    await expect(checkPlaytestSave('/project', { ...scenario, choices: [1] }, new AbortController().signal))
        .resolves.toEqual({ presentation: 'dialogue', scene: 'ending' });
});

it('rejects an external macro wrapper that the editor normalizer would remove', async () => {
    fixture({ intro: [{ options: [{ label: 'Continue' }], type: 'choice' }] });
    fakes.readManifest.mockResolvedValueOnce(JSON.stringify({ macros: '/macros.json', scenes: { intro: [] } }));
    fakes.readManifest.mockResolvedValueOnce(JSON.stringify({ $schema: 'macro.schema.json', valid: [] }));
    await expect(checkPlaytestSave('/project', scenario, new AbortController().signal))
        .rejects.toThrow("Read saved project: Saved macro '$schema' must be a command array.");
    expect(fakes.readManifest).toHaveBeenLastCalledWith('/project/macros.json');
    expect(initializeDisplay).not.toHaveBeenCalled();
});

it('stops a native goto loop without waiting for the wall clock', async () => {
    fixture({ intro: [{ name: 'loop', type: 'label' }, { label: 'loop', type: 'goto' }] });
    await expect(checkPlaytestSave('/project', scenario, new AbortController().signal)).rejects.toThrow('Replay route: The route exceeded 2000 commands.');
    expect(fakes.dispose).toHaveBeenCalledOnce();
});

it('reports a saved background that becomes unavailable during native restore', async () => {
    fixture({ intro: [{ assetUrl: '/assets/station.png', type: 'background' }, { options: [{ label: 'Continue' }], type: 'choice' }] });
    vi.spyOn(Assets, 'load').mockResolvedValue(Texture.WHITE as unknown as Awaited<ReturnType<typeof Assets.load>>);
    fakes.resolveAsset.mockResolvedValue('/mock/station.png');
    const load = Object.getOwnPropertyDescriptor(SaveManager.prototype, 'load')!.value as SaveManager['load'];
    const loadSpy = vi.spyOn(SaveManager.prototype, 'load');
    loadSpy.mockImplementation(async slot => {
        const save = await Reflect.apply(load, loadSpy.mock.contexts.at(-1), [slot]);
        fakes.resolveAsset.mockRejectedValue(new Error('File was removed.'));
        return save;
    });
    await expect(checkPlaytestSave('/project', scenario, new AbortController().signal))
        .rejects.toThrow("Restore save: Asset '/assets/station.png' could not be resolved: File was removed.");
    expect(fakes.dispose).toHaveBeenCalledOnce();
});

it('cancels while display bootstrap is pending and retires the owned resolver immediately', async () => {
    fixture({ intro: [{ options: [{ label: 'Continue' }], type: 'choice' }] });
    const display = Promise.withResolvers<void>();
    initializeDisplay.mockReturnValue(display.promise);
    const controller = new AbortController();
    const task = checkPlaytestSave('/project', scenario, controller.signal);
    const error = expect(task).rejects.toThrow('Start isolated runtime: The check was cancelled.');
    await vi.waitFor(() => expect(initializeDisplay).toHaveBeenCalledOnce());
    controller.abort();
    await error;
    expect(fakes.dispose).toHaveBeenCalledOnce();
    display.resolve();
    await display.promise;
    expect(globalThis.addEventListener).not.toHaveBeenCalledWith('keydown', expect.any(Function));
});

function fixture(scenes: SceneMap) {
    const manifest = { scenes, schemaVersion: 2 };
    fakes.readManifest.mockResolvedValue(JSON.stringify(manifest));
    fakes.loadProject.mockResolvedValue({
        characters: {}, items: { ticket: { description: 'Station ticket', name: 'Ticket', type: 'evidence' } },
        locales: {}, macros: {}, manifest, sceneNamespaces: {}, scenes,
    });
}
