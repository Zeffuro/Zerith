import type { Engine } from '@zeffuro/zerith-core';

import { beforeEach, expect, it, vi } from 'vitest';

import { createNarrativeReproducerSession, NARRATIVE_REPRODUCER_LIMIT, parseNarrativeReproducer } from '../narrativeReproducer';

type RestoreOptions = { owns: () => boolean; signal: AbortSignal };

const mocks = vi.hoisted(() => {
    function store<T extends object>(initial: T) {
        let state = initial;
        const listeners = new Set<(next: T, previous: T) => void>();
        return {
            getState: () => state,
            setState: (update: Partial<T>) => {
                const previous = state;
                state = { ...state, ...update };
                for (const listener of listeners) listener(state, previous);
            },
            subscribe: (listener: (next: T, previous: T) => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
        };
    }
    const projectPath = 'Z:/private/test';
    const scene = { kind: 'scene', name: 'start' };
    return {
        bridge: store({ engine: undefined as Engine | undefined, previewSourceFile: undefined as string | undefined }),
        editor: store({ playTrigger: 0, previewLocale: '', setPlaybackPaused: vi.fn<(paused: boolean) => void>() }),
        gate: { blocked: false, epoch: 1 },
        localization: 'source',
        nativeCapture: vi.fn((_: Engine, owns: () => boolean) => { if (!owns()) throw new Error('expired'); return { saveSchemaVersion: 3, state: { route: 'saved' } }; }),
        noop: vi.fn<() => void>(),
        playtest: store({ request: undefined }),
        project: store({ characters: {}, dirtyFiles: new Set<string>(), items: {}, locales: {}, manifest: { id: 'sample' }, projectPath, sceneDocuments: {}, sceneNamespaces: {} }),
        sameRun: () => true,
        source: 'original',
        unit: { backing: { container: 'external-scene', file: `${projectPath}/start.json`, format: 'json', prefix: [], unit: scene }, native: scene, source: scene },
        workbench: store({ tabs: [] }),
    };
});

vi.mock('@zeffuro/zerith-core', () => ({ captureNativeExecutionRunIdentity: () => mocks.sameRun, captureNativeReproducerSave: mocks.nativeCapture, registerEngineDisposal: () => mocks.noop }));
vi.mock('../../store/storeBootstrap', () => ({ useProjectStore: mocks.project }));
vi.mock('../../store/useEditorStore', () => ({ useEditorStore: mocks.editor }));
vi.mock('../../store/useEngineBridgeStore', () => ({ useEngineBridgeStore: mocks.bridge }));
vi.mock('../../store/usePlaytestStore', () => ({ usePlaytestStore: mocks.playtest }));
vi.mock('../../store/useWorkbenchStore', () => ({ useWorkbenchStore: mocks.workbench }));
vi.mock('../authorTestSession', () => ({ getAuthorTestSession: () => ({ getSnapshot: () => ({ actions: [{ after: { value: 'Z:/private/test/action' }, kind: 'variable', source: { backing: mocks.unit.backing, projectPath: 'Z:/private/test' } }] }) }) }));
vi.mock('../debugSourceBindings', () => ({ captureDebugSourceBindings: () => {
    const signature = mocks.source;
    const verify = () => signature === mocks.source;
    return { current: verify, dispose: () => {}, units: [{ ...mocks.unit, signature }], verify };
} }));
vi.mock('../previewLocalization', () => ({ capturePreviewLocalization: () => {
    const signature = mocks.localization;
    return { current: () => signature === mocks.localization, signature };
} }));
vi.mock('../previewSourceGate', () => ({ getPreviewSourceGate: () => mocks.gate, subscribePreviewSourceGate: () => mocks.noop }));
vi.mock('../sceneDocuments/reader', () => ({ sceneDocumentKey: (path: string) => path }));

function fixture() {
    const restore = vi.fn<(_save: unknown, _options: RestoreOptions) => Promise<void>>(() => Promise.resolve());
    const engine = {
        config: {}, events: { off: vi.fn(), on: vi.fn() }, flow: { currentPresentationContext: {}, isPaused: false }, items: { definitions: new Map() },
        manifest: { characters: {}, id: 'sample' }, restoreReproducerSave: restore, stateManager: { persistentState: { private: 'secret' } },
    } as unknown as Engine;
    mocks.bridge.setState({ engine });
    const session = createNarrativeReproducerSession(engine);
    const packet = async () => {
        const write = vi.fn<(text: string) => Promise<void>>(() => Promise.resolve());
        await session.copy([], write);
        return write.mock.calls[0][0];
    };
    return { packet, restore, session };
}

beforeEach(() => {
    mocks.editor.setState({ playTrigger: 0, previewLocale: '' });
    mocks.editor.getState().setPlaybackPaused.mockClear();
    mocks.localization = 'source';
    mocks.source = 'original';
    mocks.project.setState({ dirtyFiles: new Set() });
});

it('restores the primary save alone while capturing detached bounded evidence', async () => {
    const { packet, restore, session } = fixture();
    const text = await packet();
    expect(text).toContain('"actions":[{"after":{"value":"[local path]"}');
    expect(text).not.toContain('Z:/private/test');
    expect(text).not.toContain('secret');
    expect(text).not.toContain('persistent');
    const modified = text.replace('"kind":"variable"', '"kind":"command","type":"delete"');
    await session.restore(modified);
    expect(restore).toHaveBeenCalledOnce();
    expect(mocks.editor.getState().setPlaybackPaused).toHaveBeenCalledExactlyOnceWith(false);
    expect(restore.mock.calls[0][0]).toEqual({ saveSchemaVersion: 3, state: { route: 'saved' } });
});

it('refuses invalid, unsupported and oversized input before using native restore', async () => {
    const { packet, restore, session } = fixture();
    const text = await packet();
    await expect(session.restore('{')).rejects.toThrow('valid preview snapshot JSON');
    await expect(session.restore(text.replace('"version":1', '"version":2'))).rejects.toThrow('supported preview snapshot');
    expect(() => parseNarrativeReproducer('é'.repeat(NARRATIVE_REPRODUCER_LIMIT / 2 + 1))).toThrow('size limit');
    expect(restore).not.toHaveBeenCalled();
});

it('refuses dirty source, a different authored unit, and a different effective locale', async () => {
    const { packet, restore, session } = fixture();
    const text = await packet();
    mocks.project.setState({ dirtyFiles: new Set(['start.json']) });
    await expect(session.restore(text)).rejects.toThrow('saved, validated project source');
    mocks.project.setState({ dirtyFiles: new Set() });
    mocks.source = 'edited';
    await expect(session.restore(text)).rejects.toThrow('project source or preview scene');
    mocks.source = 'original';
    mocks.localization = 'another runtime locale';
    await expect(session.restore(text)).rejects.toThrow('locale or preview environment');
    expect(restore).not.toHaveBeenCalled();
});

it('latches owner ABA through the native admission callback', async () => {
    const { packet, restore, session } = fixture();
    const text = await packet();
    restore.mockImplementationOnce((_save, { owns, signal }) => {
        expect(owns()).toBe(true);
        const original = mocks.bridge.getState().engine;
        mocks.bridge.setState({ engine: undefined });
        mocks.bridge.setState({ engine: original });
        expect(signal.aborted).toBe(true);
        expect(owns()).toBe(false);
        return Promise.resolve();
    });
    await expect(session.restore(text)).rejects.toThrow('Preview changed');
    await expect(session.restore(text)).resolves.toBeUndefined();
});

it('does not publish to the clipboard after the source becomes dirty during proof hashing', async () => {
    const { session } = fixture();
    const write = vi.fn<(text: string) => Promise<void>>(() => Promise.resolve());
    const pending = session.copy([], write);
    mocks.project.setState({ dirtyFiles: new Set(['start.json']) });
    mocks.project.setState({ dirtyFiles: new Set() });
    await expect(pending).rejects.toThrow('Preview changed');
    expect(write).not.toHaveBeenCalled();
});

it('cancels an in-flight request without granting its guard to a successor', async () => {
    const { packet, restore, session } = fixture();
    const text = await packet();
    const entered = Promise.withResolvers<RestoreOptions>();
    const wait = Promise.withResolvers<void>();
    restore.mockImplementationOnce((_save, options) => { entered.resolve(options); return wait.promise; });
    const pending = session.restore(text);
    const { owns, signal } = await entered.promise;
    session.cancel();
    await expect(session.restore(text)).resolves.toBeUndefined();
    expect(owns()).toBe(false);
    expect(signal.aborted).toBe(true);
    wait.resolve();
    await expect(pending).rejects.toThrow('Preview changed');
});
