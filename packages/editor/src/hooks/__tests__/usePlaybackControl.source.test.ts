import type { Engine } from '@zeffuro/zerith-core';

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@pixi/sound', () => ({ sound: {} }));

const mocks = vi.hoisted(() => ({ cancel: vi.fn(), current: vi.fn(() => true), prepare: vi.fn<(...arguments_: unknown[]) => { epoch: number } | undefined>(() => ({ epoch: 1 })), setSource: vi.fn() }));
vi.mock('../../services/sourceDebugController', () => ({ findSourceDebugController: () => ({ cancel: mocks.cancel, getSnapshot: () => ({ active: false }) }) }));
vi.mock('../../services/previewSourceGate', () => ({ getPreviewSourceGate: () => ({ blocked: false }), isPreviewExecutionCurrent: mocks.current, preparePreviewExecution: mocks.prepare }));
vi.mock('../../store/storeBootstrap', () => ({ useProjectStore: { getState: () => ({ activeFile: '/scene.zerith' }) } }));
vi.mock('../../store/useEngineBridgeStore', () => ({ useEngineBridgeStore: { getState: () => ({ setPreviewSourceFile: mocks.setSource }) } }));
vi.mock('../../store/usePlaytestStore', () => ({ usePlaytestStore: { getState: () => ({}) } }));

import { startPreviewPlayback } from '../usePlaybackControl';

function fixture() {
    let finish!: () => void;
    const engine = { clear: vi.fn(), flow: { stop: vi.fn() }, scenes: { addScene: vi.fn(), jumpToScene: vi.fn(() => new Promise<void>(resolve => { finish = resolve; })) }, start: vi.fn() };
    return { engine: engine as unknown as Engine, finish: () => finish(), methods: engine };
}

beforeEach(() => {
    mocks.prepare.mockReset().mockReturnValue({ epoch: 1 });
    mocks.current.mockReset().mockReturnValue(true);
    mocks.setSource.mockClear();
    mocks.cancel.mockClear();
});

describe('preview start source boundary', () => {
    it('refuses invalid input before clearing or loading an executable scene', async () => {
        const f = fixture();
        mocks.prepare.mockImplementation(() => {});
        await startPreviewPlayback(f.engine, [], 0, 1, () => 1, true);
        expect(f.methods.clear).not.toHaveBeenCalled();
        expect(mocks.cancel).not.toHaveBeenCalled();
        expect(f.methods.scenes.jumpToScene).not.toHaveBeenCalled();
        expect(f.methods.start).not.toHaveBeenCalled();
    });

    it.each(['source', 'request', 'validation'] as const)('fences in-flight %s changes before starting loaded assets', async reason => {
        const f = fixture();
        let request = 1;
        const pending = startPreviewPlayback(f.engine, [], 0, request, () => request, true);
        if (reason === 'source') mocks.current.mockReturnValue(false);
        if (reason === 'request') request++;
        if (reason === 'validation') mocks.prepare.mockImplementation(() => {});
        f.finish(); await pending;
        expect(f.methods.start).not.toHaveBeenCalled();
    });

    it.each([false, true])('passes explicit=%s through the gate and freshly validates after loading', async explicit => {
        const f = fixture();
        const pending = startPreviewPlayback(f.engine, [], 0, 1, () => 1, explicit);
        f.finish(); await pending;
        expect(mocks.prepare).toHaveBeenNthCalledWith(1, f.engine, 'preview play', explicit);
        expect(mocks.prepare).toHaveBeenNthCalledWith(2, f.engine, 'preview loaded');
        expect(f.methods.start).toHaveBeenCalledOnce();
        expect(mocks.cancel).toHaveBeenCalledOnce();
    });
});
