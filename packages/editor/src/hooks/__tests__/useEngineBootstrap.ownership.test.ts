import type { Engine, EngineConfig, Script } from '@zeffuro/zerith-core';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../services/previewContinuity', () => ({ capturePreviewContinuation: vi.fn() }));

const mocks = vi.hoisted(() => ({
    bootstrap: vi.fn<(options: { authoredReadStorageKey?: string; authoredReadTracking?: boolean; canvas: HTMLCanvasElement; config?: EngineConfig; defaultStorage?: EngineConfig['storage']; macros?: Record<string, unknown>; signal?: AbortSignal; untrackedReadScenes?: readonly string[] }) => Promise<Engine>>(),
    characters: {},
    config: vi.fn<() => Promise<string>>(),
    detachDebug: vi.fn(),
    effect: undefined as (() => (() => void) | undefined) | undefined,
    fontLoad: vi.fn<(face: FontFace) => Promise<FontFace>>(),
    generation: 1,
    listeners: new Set<() => void>(),
    macros: Object.fromEntries<Script>([['conversation', []]]),
    manifest: { id: 'shared', title: 'Shared' },
    path: '/A',
    published: undefined as Engine | undefined,
    release: vi.fn(),
    resolve: vi.fn<() => Promise<string>>(),
    resolvers: [] as { dispose: ReturnType<typeof vi.fn>; resolve: ReturnType<typeof vi.fn> }[],
    setEngine: vi.fn<(value: Engine | undefined, previewRevision?: number) => void>(),
}));
vi.mock('react', () => ({ useEffect: (effect: () => () => void) => { mocks.effect = effect; }, useRef: (value: unknown) => ({ current: value }) }));
vi.mock('pixi.js', () => ({ CanvasTextMetrics: { clearMetrics: vi.fn() } }));
vi.mock('@zeffuro/zerith-core', async () => {
    const { FlowManager } = await import('../../../../core/src/managers/FlowManager');
    return { bootstrapEngine: mocks.bootstrap, EngineConfigSchema: { safeParse: (data: unknown) => ({ data, success: true }) }, FlowManager };
});
vi.mock('../../services/fs', () => ({ fsJoin: (...parts: string[]) => Promise.resolve(parts.join('/')), fsReadTextFile: mocks.config }));
vi.mock('../../services/gamePreviewLoggerBridge', () => ({ createGamePreviewLogger: vi.fn() }));
vi.mock('../../services/previewSceneNavigation', () => ({ createPreviewSceneNavigationHandler: vi.fn() }));
vi.mock('../../services/runtime/assetUrls', () => ({
    createProjectAssetResolver: () => {
        const resolver = { dispose: vi.fn(), resolve: vi.fn() };
        mocks.resolvers.push(resolver);
        return resolver;
    },
    releaseEditorAssetUrl: mocks.release, resolveProjectAssetUrl: mocks.resolve,
}));
function projectState() { return { characters: mocks.characters, locales: {}, macros: mocks.macros, manifest: mocks.manifest, previewRevision: 7, projectGeneration: mocks.generation, projectPath: mocks.path, sceneNamespaces: {}, scenePaths: {}, scenes: {} }; }
vi.mock('../../store/storeBootstrap', () => {
    return { useProjectStore: Object.assign((selector: (value: ReturnType<typeof projectState>) => unknown) => selector(projectState()), { getState: projectState, subscribe: (listener: () => void) => { mocks.listeners.add(listener); return () => mocks.listeners.delete(listener); } }) };
});
vi.mock('../../store/useEditorStore', () => ({ useEditorStore: { getState: () => ({ clearActiveExecutionPath: vi.fn(), playTrigger: 0, setPlaybackPaused: vi.fn(), stopTrigger: 0 }) } }));
vi.mock('../../store/useEngineBridgeStore', () => ({ useEngineBridgeStore: { getState: () => ({ engine: mocks.published, setEngine: mocks.setEngine }) } }));
vi.mock('../../store/usePlaytestStore', () => ({ usePlaytestStore: { getState: () => ({ request: undefined }) } }));
vi.mock('../../store/useSettingsStore', () => ({ useSettingsStore: { getState: () => ({ isMuted: false }) } }));
vi.mock('../useDebugBridge', () => ({ useDebugBridge: () => ({ attachDebugBridge: () => mocks.detachDebug }) }));
vi.mock('../usePlaybackControl', () => ({ startPreviewPlayback: vi.fn() }));

import { EventBus } from '../../../../core/src/managers/EventBus';
import { FlowManager } from '../../../../core/src/managers/FlowManager';
import { ReadProgressManager } from '../../../../core/src/managers/ReadProgressManager';
import { SceneManager } from '../../../../core/src/managers/SceneManager';
import { captureAuthoredReadOwner } from '../../../../core/src/runtime/authoredReadIdentity';
import { getPreviewReadStatus } from '../../services/previewReadScope';
import { useEngineBootstrap } from '../useEngineBootstrap';

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
    return { promise, reject, resolve };
}
function engine() {
    return { destroy: vi.fn(), readProgress: {}, scenes: { addScene: vi.fn(), jumpToScene: vi.fn() }, setInputEnabled: vi.fn(), stateManager: { setPersistent: vi.fn() } };
}
function PreviewBootstrap(reference?: { current: HTMLCanvasElement }, activeFile?: string, script: Script = []) {
    useEngineBootstrap({
        activeFileReference: { current: activeFile }, canvasKey: 'test-canvas', canvasReference: reference ?? { current: {} as HTMLCanvasElement },
        containerReference: { current: {} as HTMLDivElement }, localizationReloadKey: '', manifest: mocks.manifest,
        playbackRequestIdReference: { current: 0 }, projectDataReference: { current: { characters: mocks.characters, items: {}, macros: mocks.macros, scenes: {} } },
        projectPath: mocks.path, reloadToken: 0, scriptReference: { current: script }, setPreviewLogCaptureEnabled: vi.fn(),
    });
    const cleanup = mocks.effect?.();
    if (!cleanup) throw new Error('Effect cleanup missing');
    return cleanup;
}

describe('preview bootstrap lifetime', () => {
    const fonts = new Set<FontFace>();
    const faces: FontFace[] = [];
    beforeEach(() => {
        vi.resetAllMocks();
        mocks.path = '/A'; mocks.generation = 1; mocks.listeners.clear(); mocks.characters = {}; mocks.macros = { conversation: [] }; mocks.manifest = { id: 'shared', title: 'Shared' };
        mocks.published = undefined;
        mocks.setEngine.mockImplementation(value => { mocks.published = value; });
        mocks.resolvers.length = 0; fonts.clear(); faces.length = 0;
        vi.stubGlobal('document', { fonts });
        vi.stubGlobal('FontFace', class {
            constructor() { faces.push(this as unknown as FontFace); }
            load() { return mocks.fontLoad(this as unknown as FontFace); }
        });
        mocks.config.mockResolvedValue(JSON.stringify({ preview: { fontAssetUrl: '/font.ttf' }, theme: { fontFamily: 'Shared' } }));
        mocks.resolve.mockResolvedValue('data:font');
        mocks.fontLoad.mockImplementation(face => Promise.resolve(face));
        mocks.bootstrap.mockImplementation(() => Promise.resolve(engine() as unknown as Engine));
    });
    afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

    it.each(['config', 'resolve', 'load'] as const)('blocks stale %s completion after A to B to A before effect cleanup', async phase => {
        const pending = deferred<never>();
        if (phase === 'config') mocks.config.mockReturnValueOnce(pending.promise);
        if (phase === 'resolve') mocks.resolve.mockReturnValueOnce(pending.promise);
        if (phase === 'load') mocks.fontLoad.mockReturnValueOnce(pending.promise);
        const cleanup = PreviewBootstrap();
        if (phase === 'resolve') await vi.waitFor(() => expect(mocks.resolve).toHaveBeenCalledOnce());
        if (phase === 'load') await vi.waitFor(() => expect(faces).toHaveLength(1));
        mocks.path = '/B'; mocks.generation++;
        mocks.path = '/A'; mocks.generation++;
        // The old effect has not cleaned up, but its captured generation is already stale.
        pending.resolve((phase === 'config' ? '{}' : (phase === 'resolve' ? 'data:stale' : faces[0])) as never);
        await new Promise(resolve => setTimeout(resolve, 0));
        await vi.waitFor(() => {
            if (phase !== 'config') expect(mocks.release).toHaveBeenCalledOnce();
            expect(mocks.bootstrap).not.toHaveBeenCalled();
        });
        expect(fonts.size).toBe(0);
        cleanup();
    });

    it.each(['resolve', 'load'] as const)('cleanup during pending %s allows only the replacement to publish', async phase => {
        const pending = deferred<never>();
        if (phase === 'resolve') mocks.resolve.mockReturnValueOnce(pending.promise);
        else mocks.fontLoad.mockReturnValueOnce(pending.promise);
        const oldCleanup = PreviewBootstrap();
        await vi.waitFor(() => expect(phase === 'resolve' ? mocks.resolve.mock.calls.length : faces.length).toBe(1));
        oldCleanup();
        const nextCleanup = PreviewBootstrap();
        await vi.waitFor(() => expect(mocks.setEngine).toHaveBeenCalledWith(expect.any(Object), 7));
        const newFaces = [...fonts];
        pending.resolve((phase === 'resolve' ? 'data:old' : faces[0]) as never);
        await vi.waitFor(() => expect(mocks.release).toHaveBeenCalledTimes(2));
        expect([...fonts]).toEqual(newFaces);
        expect(mocks.bootstrap).toHaveBeenCalledOnce();
        nextCleanup();
        expect(fonts.size).toBe(0);
    });

    it.each(['success', 'failure'] as const)('settles old bootstrap %s without disposing the replacement owner', async outcome => {
        const pending = deferred<Engine>();
        mocks.bootstrap.mockReturnValueOnce(pending.promise);
        const cleanup = PreviewBootstrap();
        await vi.waitFor(() => expect(mocks.bootstrap).toHaveBeenCalledOnce());
        const oldSignal = mocks.bootstrap.mock.calls[0][0].signal;
        expect(oldSignal?.aborted).toBe(false);
        cleanup();
        expect(oldSignal?.aborted).toBe(true);
        const nextCleanup = PreviewBootstrap();
        await vi.waitFor(() => expect(mocks.bootstrap).toHaveBeenCalledTimes(2));
        await vi.waitFor(() => expect(mocks.setEngine).toHaveBeenCalledWith(expect.any(Object), 7));
        const replacement = mocks.published;
        const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const oldEngine = engine();
        if (outcome === 'success') pending.resolve(oldEngine as unknown as Engine);
        else pending.reject(new Error('old bootstrap failed'));
        await vi.waitFor(() => expect(mocks.resolvers[0].dispose).toHaveBeenCalledTimes(2));
        expect(mocks.resolvers[1].dispose).not.toHaveBeenCalled();
        expect(fonts.size).toBe(1);
        expect(mocks.published).toBe(replacement);
        expect(warning).not.toHaveBeenCalled();
        if (outcome === 'success') expect(oldEngine.destroy).toHaveBeenCalledOnce();
        nextCleanup();
        expect(mocks.published).toBeUndefined();
    });

    it('rejects a result belonging to a replaced canvas before effect cleanup', async () => {
        const pending = deferred<Engine>();
        mocks.bootstrap.mockReturnValueOnce(pending.promise);
        const canvasReference = { current: {} as HTMLCanvasElement };
        const firstCanvas = canvasReference.current;
        const cleanup = PreviewBootstrap(canvasReference);
        await vi.waitFor(() => expect(mocks.bootstrap).toHaveBeenCalledOnce());
        expect(mocks.bootstrap.mock.calls[0][0].canvas).toBe(firstCanvas);
        canvasReference.current = {} as HTMLCanvasElement;
        const stale = engine();
        pending.resolve(stale as unknown as Engine);
        await vi.waitFor(() => expect(stale.destroy).toHaveBeenCalledOnce());
        expect(mocks.setEngine).not.toHaveBeenCalled();
        expect(fonts.size).toBe(0);
        cleanup();
    });

    it('reports deferred cleanup errors from a stale renderer without clearing the replacement', async () => {
        const pending = deferred<Engine>();
        mocks.bootstrap.mockReturnValueOnce(pending.promise);
        const cleanup = PreviewBootstrap();
        await vi.waitFor(() => expect(mocks.bootstrap).toHaveBeenCalledOnce());
        cleanup();
        const nextCleanup = PreviewBootstrap();
        await vi.waitFor(() => expect(mocks.published).toBeDefined());
        const replacement = mocks.published;
        const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
        pending.reject(new AggregateError([new Error('renderer cleanup failed')], 'Application cleanup failed'));
        await vi.waitFor(() => expect(warning).toHaveBeenCalledOnce());
        expect(mocks.published).toBe(replacement);
        expect(fonts.size).toBe(1);
        nextCleanup();
    });

    it('wires the authored-only key and synthetic preview exclusion into actual bootstrap options', async () => {
        const cleanup = PreviewBootstrap(); await vi.waitFor(() => expect(mocks.published).toBeDefined());
        const options = mocks.bootstrap.mock.calls[0][0];
        expect(options.authoredReadStorageKey).toMatch(/^zerith:editor:authored-v2:sha256:[a-f\d]{64}$/u);
        expect(options.authoredReadTracking).toBe(true); expect(options.untrackedReadScenes).toEqual(['preview']);
        expect(getPreviewReadStatus(mocks.published!)).toEqual({ enabled: true, key: options.authoredReadStorageKey });
        const first = mocks.published!; cleanup(); expect(getPreviewReadStatus(first)).toBeUndefined();
    });

    it('keeps one project scope across two synthetic files, scopes all macros and separates another root', async () => {
        vi.stubGlobal('__TAURI_INTERNALS__', {});
        vi.stubGlobal('localStorage', {});
        mocks.config.mockResolvedValue(JSON.stringify({ storage: { scope: 'original-provider' } }));
        const first = PreviewBootstrap(undefined, '/A/first.zvn'); await vi.waitFor(() => expect(mocks.bootstrap).toHaveBeenCalledOnce());
        const a = mocks.bootstrap.mock.calls[0][0]; first();
        const second = PreviewBootstrap(undefined, '/A/second.zvn'); await vi.waitFor(() => expect(mocks.bootstrap).toHaveBeenCalledTimes(2));
        const b = mocks.bootstrap.mock.calls[1][0]; second();
        mocks.path = '/B'; mocks.generation++;
        const third = PreviewBootstrap(undefined, '/B/first.zvn'); await vi.waitFor(() => expect(mocks.bootstrap).toHaveBeenCalledTimes(3));
        const c = mocks.bootstrap.mock.calls[2][0];
        expect(a.authoredReadStorageKey).toBe(b.authoredReadStorageKey); expect(a.authoredReadStorageKey).not.toBe(c.authoredReadStorageKey);
        for (const options of [a, b, c]) { expect(options.untrackedReadScenes).toEqual(['preview']); expect(options.macros).toEqual({ conversation: [] }); expect(options.config?.storage).toEqual({ scope: 'original-provider' }); expect(options.defaultStorage).toBeUndefined(); }
        third();
    });

    it('reuses the existing native Preview slot key for plain and compressed saves', async () => {
        const key = 'zerith_save_1';
        const oldSave = '{"saveSchemaVersion":2}';
        const slots = new Map([[key, oldSave]]);
        vi.stubGlobal('__TAURI_INTERNALS__', {});
        vi.stubGlobal('localStorage', {
            getItem: (name: string) => slots.get(name),
            removeItem: (name: string) => slots.delete(name),
            setItem: (name: string, value: string) => {
                if (value.length > 1024) throw new DOMException('Storage is full.', 'QuotaExceededError');
                slots.set(name, value);
            },
        });
        const cleanup = PreviewBootstrap();
        await vi.waitFor(() => expect(mocks.published).toBeDefined());
        const options = mocks.bootstrap.mock.calls[0][0];
        expect(options.config?.storage).toBeUndefined();
        const storage = options.defaultStorage;
        expect(storage?.getItem(key)).toBe(oldSave);
        const fullSave = JSON.stringify({ rollback: { frames: Array.from({ length: 300 }, () => 'Le café 🚆') }, saveSchemaVersion: 3 });
        storage?.setItem(key, fullSave);
        expect(slots.get(key)).toMatch(/^zerith:zlib:1:/u);
        expect(storage?.getItem(key)).toBe(fullSave);
        expect([...slots.keys()]).toEqual([key]);
        cleanup();
    });

    it('leaves default browser Preview storage to Core', async () => {
        vi.stubGlobal('localStorage', {});
        const cleanup = PreviewBootstrap();
        await vi.waitFor(() => expect(mocks.published).toBeDefined());
        const options = mocks.bootstrap.mock.calls[0][0];
        expect(options.defaultStorage).toBeUndefined();
        expect(options.config?.storage).toBeUndefined();
        cleanup();
    });

    it('publishes the idle engine without installing or entering the preview scene', async () => {
        const native = engine();
        mocks.bootstrap.mockResolvedValue(native as unknown as Engine);
        const cleanup = PreviewBootstrap(undefined, '/A/closing.zerith', [{ speaker: '', text: 'Opening', type: 'dialogue' }]);
        await vi.waitFor(() => expect(mocks.published).toBe(native));
        expect(native.scenes.addScene).not.toHaveBeenCalled();
        expect(native.scenes.jumpToScene).not.toHaveBeenCalled();
        cleanup();
    });

    it('keeps the preview engine available with tracking off when crypto is unavailable', async () => {
        vi.stubGlobal('crypto', {}); const cleanup = PreviewBootstrap(); await vi.waitFor(() => expect(mocks.published).toBeDefined());
        const options = mocks.bootstrap.mock.calls[0][0]; expect(options.authoredReadTracking).toBe(false); expect(options.authoredReadStorageKey).toBeUndefined();
        expect(getPreviewReadStatus(mocks.published!)).toEqual({ enabled: false }); cleanup();
    });

    it('refuses a pending scope after a project switch without publishing or starting bootstrap', async () => {
        let release!: (value: ArrayBuffer) => void;
        vi.stubGlobal('crypto', { subtle: { digest: () => new Promise<ArrayBuffer>(resolve => { release = resolve; }) } });
        const cleanup = PreviewBootstrap(); mocks.path = '/B'; mocks.generation++; for (const listener of mocks.listeners) listener();
        release(new ArrayBuffer(32)); await new Promise(resolve => setTimeout(resolve, 0));
        expect(mocks.bootstrap).not.toHaveBeenCalled(); expect(mocks.setEngine).not.toHaveBeenCalled(); cleanup();
    });

    it.each(['project', 'manifest', 'macros', 'characters'])('retires a genuine native read owner before disposal callbacks when storage replaces %s', async replacement => {
        const events = new EventBus(), logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn() };
        const scenes = new SceneManager({ assets: { preloadSceneAssets: async () => {} }, events, logger });
        scenes.loadOwnedContent({ A: [{ lineId: 'shared', speaker: '', text: 'Owned', type: 'dialogue' }] }); await scenes.jumpToScene('A');
        const flow = new FlowManager({ events, handlers: new Map(), logger: logger as never, scenes });
        let owner: ReturnType<typeof captureAuthoredReadOwner>;
        flow.registerHandler({ autoNext: false, execute: (command, context) => { owner = captureAuthoredReadOwner(flow, command, context); }, type: 'dialogue' }); flow.start();
        for (let index = 0; index < 20; index++) await Promise.resolve(); expect(owner?.current()).toBe(true);
        const native = { ...engine(), flow }; native.destroy.mockImplementation(() => { expect(owner?.current()).toBe(false); throw new Error('Disposal hook failed'); });
        mocks.bootstrap.mockResolvedValue(native as unknown as Engine); const warning = vi.spyOn(console, 'warn').mockImplementation(() => { throw new Error('Warning hook failed'); });
        const cleanup = PreviewBootstrap(); await vi.waitFor(() => expect(mocks.published).toBeDefined()); const observer = vi.fn(); mocks.listeners.add(observer);
        const storage = { getItem: vi.fn((): string | undefined => {
            switch (replacement) {
                case 'macros': {
                    mocks.macros = { composition: [] };
                    break;
                }
                case 'manifest': {
                    mocks.manifest = { id: 'other', title: 'Shared' };
                    break;
                }
                case 'project': {
                    mocks.path = '/B';
                    mocks.generation++;
                    break;
                }
                default: {
                    mocks.characters = { hero: { displayName: 'Hero', name: 'hero' } };
                }
            }
            for (const listener of mocks.listeners) listener(); expect(owner?.current()).toBe(false); return; }), removeItem: vi.fn(), setItem: vi.fn() };
        const progress = new ReadProgressManager(storage); progress.markReadAuthored(owner!.reference!, owner!.current);
        expect(owner?.current()).toBe(false); expect(storage.setItem).not.toHaveBeenCalled(); expect(observer).toHaveBeenCalledOnce(); expect(native.destroy).toHaveBeenCalledOnce(); expect(warning).toHaveBeenCalledOnce();
        expect(getPreviewReadStatus(native as unknown as Engine)).toBeUndefined();
        expect(mocks.published).toBeUndefined(); expect(mocks.detachDebug).toHaveBeenCalledOnce(); cleanup(); flow.destroy();
    });

    it('does not retire a mounted engine on ordinary source or tree notifications', async () => {
        const cleanup = PreviewBootstrap(); await vi.waitFor(() => expect(mocks.published).toBeDefined()); const current = mocks.published!;
        for (const listener of mocks.listeners) listener(); expect(Reflect.get(current, 'destroy')).not.toHaveBeenCalled(); expect(getPreviewReadStatus(current)?.enabled).toBe(true); cleanup();
    });

    it('disposes the current font and resolver on bootstrap failure', async () => {
        mocks.bootstrap.mockRejectedValue(new Error('current bootstrap failed'));
        const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const cleanup = PreviewBootstrap();
        await vi.waitFor(() => expect(warning).toHaveBeenCalledOnce());
        expect(fonts.size).toBe(0);
        expect(mocks.resolvers[0].dispose).toHaveBeenCalledOnce();
        cleanup();
    });
});
