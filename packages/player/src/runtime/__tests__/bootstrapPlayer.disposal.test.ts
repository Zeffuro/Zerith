import type { Engine, EngineBootstrapOptions, EngineConfig } from '@zeffuro/zerith-core';

import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    accessibility: vi.fn(), bootstrap: vi.fn<(options: EngineBootstrapOptions) => Promise<Engine>>(), clearVisualAnnouncements: vi.fn(), display: vi.fn(),
    engine: { destroy: vi.fn(), events: { off: vi.fn(), on: vi.fn() }, start: vi.fn(), startScreen: { show: vi.fn(async () => {}) } },
    prefetch: { dispose: vi.fn(), prefetchGlobalAndScene: vi.fn(), prefetchLikelyNextScenes: vi.fn() }, shell: vi.fn(),
}));
vi.mock('@zeffuro/zerith-core', async () => {
    const schemas = await import('@zeffuro/zerith-core/schemas');
    const resolver = await import('../../../../core/src/utils/ManifestResolver');
    const { registerEngineDisposal } = await import('../../../../core/src/runtime/engineDisposal');
    return {
        bootstrapEngine: mocks.bootstrap,
        createDesktopAnnouncementQueue: () => Promise.resolve(undefined),
        EngineConfigSchema: schemas.EngineConfigSchema,
        parseSceneFile: schemas.parseSceneFile,
        registerEngineDisposal,
        resolveManifestValue: resolver.resolveManifestValue,
        resolveScenes: resolver.resolveScenes,
    };
});
vi.mock('../playerAccessibility', () => ({ configurePlayerAccessibilityShell: (_canvas: unknown, config: EngineConfig) => ({
    clearVisualAnnouncements: mocks.clearVisualAnnouncements, config, dispose: mocks.accessibility,
}) }));
vi.mock('../desktopDisplayControls', () => ({ createPlayerDisplayControls: () => ({ dispose: mocks.display }) }));
vi.mock('../compiledContentPrefetch', () => ({ createRuntimeContentPrefetcher: () => mocks.prefetch, loadCompiledContentManifest: () => Promise.resolve({}) }));

import { disposeEngineResources } from '../../../../core/src/runtime/engineDisposal';
import { bootstrapPlayer } from '../bootstrapPlayer';

afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); });

describe('player cleanup through native Engine disposal', () => {
    it.each([false, true])('preserves destroy identity and cleans every resource when shell failure=%s', async fails => {
        vi.stubGlobal('document', {});
        vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(Response.json({ scenes: { intro: { commands: [] } } }))));
        const engine = { destroy: vi.fn(), events: { off: vi.fn(), on: vi.fn() }, start: vi.fn(), startScreen: { show: vi.fn(async () => {}) } };
        mocks.bootstrap.mockResolvedValue(engine as unknown as Engine);
        if (fails) mocks.shell.mockImplementation(() => { throw new Error('Shell cleanup failed'); });
        const original = engine.destroy;
        await bootstrapPlayer({ baseUrl: 'https://host/sub/', canvas: {} as HTMLCanvasElement, configUrl: false, preloadAssets: false,
            shell: () => ({ dispose: mocks.shell, start: async () => {} }) });
        expect(engine.destroy).toBe(original);
        expect(engine.events.on).toHaveBeenCalledWith('presentation:cleared', mocks.clearVisualAnnouncements);
        expect(engine.events.on).toHaveBeenCalledWith('state:loaded', mocks.clearVisualAnnouncements);
        if (fails) expect(() => disposeEngineResources(engine)).toThrow(AggregateError);
        else disposeEngineResources(engine);
        expect(mocks.shell).toHaveBeenCalledOnce(); expect(mocks.display).toHaveBeenCalledOnce();
        expect(mocks.prefetch.dispose).toHaveBeenCalledOnce(); expect(mocks.accessibility).toHaveBeenCalledOnce();
        expect(engine.events.off).toHaveBeenCalledWith('scene:loaded', expect.any(Function));
        expect(engine.events.off).toHaveBeenCalledWith('presentation:cleared', mocks.clearVisualAnnouncements);
        expect(engine.events.off).toHaveBeenCalledWith('state:loaded', mocks.clearVisualAnnouncements);
        disposeEngineResources(engine); expect(mocks.shell).toHaveBeenCalledOnce();
    });
});
