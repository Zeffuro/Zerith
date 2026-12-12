import type { Engine } from '@zeffuro/zerith-core';

import { describe, expect, it, vi } from 'vitest';

const currentRun = vi.hoisted(() => vi.fn().mockReturnValue(true));
vi.mock('@zeffuro/zerith-core', () => ({ captureNativeExecutionRunLifetime: () => currentRun, deepClone: structuredClone, WEATHER_PRESET_DEFAULTS: {} }));
vi.mock('../previewContinuity', () => ({ capturePreviewContinuation: vi.fn() }));

import { FlowManager } from '../../../../core/src/managers/FlowManager';
import { useProjectStore } from '../../store/storeBootstrap';
import { useEngineBridgeStore } from '../../store/useEngineBridgeStore';
import { useWorkbenchStore } from '../../store/useWorkbenchStore';
import { createPreviewSourceGate, getPreviewSourceGate, preparePlaytestExecution, preparePreviewExecution } from '../previewSourceGate';
import { flushSceneDocument } from '../sceneDocuments/compilation';
import { queueSceneDocumentText } from '../sceneDocuments/drafts';
import { compileSceneDocument, sceneDocumentKey } from '../sceneDocuments/reader';

function fixture(captureContinuation?: Parameters<typeof createPreviewSourceGate>[0]['captureContinuation']) {
    let source: { errors: string[]; pending: boolean; sourceFile?: string } = { errors: [], pending: false };
    let generation = 1;
    let previewRevision = 0;
    let release!: () => void;
    const engine = {
        clear: vi.fn(),
        display: { canvas: { inert: false } },
        flow: { acquireSuspension: vi.fn(() => { release = vi.fn(); return release; }), currentPresentationContext: { provenance: { origin: { kind: 'authored' } } }, currentPresentationSettled: true },
        isStarted: false,
        pause: vi.fn(),
        setInputEnabled: vi.fn(),
        stop: vi.fn(),
    };
    let current = engine as unknown as Engine | undefined;
    const flush = vi.fn();
    const gate = createPreviewSourceGate({ captureContinuation, engine: () => current, flush, generation: () => generation, previewRevision: () => previewRevision, source: () => source });
    return {
        engine: engine as unknown as Engine, flush, gate, methods: engine, release: () => release,
        revision: (changedSource?: string, settledDraftSource = changedSource, delta = 1) => {
            previewRevision += delta;
            gate.refresh(changedSource, settledDraftSource);
        },
        setEngine: (next?: Engine) => { current = next; gate.refresh(); },
        setGeneration: () => { generation++; gate.refresh(); },
        source: (next: typeof source) => { source = next; gate.refresh(); },
    };
}

describe('preview source ownership gate', () => {
    it('acquires a source suspension synchronously and retains it after equal settlement', () => {
        const f = fixture();
        f.source({ errors: [], pending: true });
        expect(f.methods.pause).toHaveBeenCalledOnce();
        expect(f.methods.setInputEnabled).toHaveBeenCalledWith(false);
        expect(f.methods.flow.acquireSuspension).toHaveBeenCalledOnce();
        f.source({ errors: [], pending: false });
        expect(f.gate.getSnapshot().blocked).toBe(true);
        expect(f.release()).not.toHaveBeenCalled();
        expect(f.gate.prepare(f.engine, 'automatic replay')).toBeUndefined();
        expect(f.flush).not.toHaveBeenCalled();
        expect(f.gate.prepare(f.engine, 'explicit resume', true)).toBeDefined();
        expect(f.flush).toHaveBeenCalledWith('explicit resume');
        expect(f.release()).toHaveBeenCalledOnce();
    });

    it('permanently invalidates an in-flight start even when pending settles before loading completes', () => {
        const f = fixture();
        const token = f.gate.prepare(f.engine, 'start', true)!;
        f.source({ errors: [], pending: true });
        f.source({ errors: [], pending: false });
        expect(f.gate.isCurrent(token)).toBe(false);
        f.gate.prepare(f.engine, 'resume', true);
        expect(f.gate.isCurrent(token)).toBe(false);
    });

    it('preserves the current run after an equivalent edit and fences the canvas until explicit continuation', () => {
        const f = fixture();
        f.methods.isStarted = true;
        f.gate.refresh();
        f.source({ errors: [], pending: true, sourceFile: '/scenes/intro.zerith' });
        expect(f.methods.display.canvas.inert).toBe(true);
        expect(f.gate.prepare(f.engine, 'resume', true, 'continue')).toBeUndefined();
        f.source({ errors: [], pending: false });
        expect(f.gate.getSnapshot()).toMatchObject({ blocked: true, canResume: true, restartReason: undefined });
        expect(f.gate.prepare(f.engine, 'resume', true, 'continue')).toBeDefined();
        expect(f.methods.display.canvas.inert).toBe(false);
    });

    it('requires explicit Play on the replacement after executable source changes', () => {
        const f = fixture();
        f.methods.isStarted = true;
        f.gate.refresh();
        const sourceFile = '/scenes/intro.zerith';
        f.source({ errors: [], pending: true, sourceFile });
        f.revision(sourceFile);
        f.source({ errors: [], pending: false });
        expect(f.gate.getSnapshot()).toMatchObject({ canResume: false, restartReason: 'source-changed', sourceFile, waitingForRuntime: true });
        expect(f.gate.prepare(f.engine, 'old play', true)).toBeUndefined();
        expect(f.gate.prepare(f.engine, 'old resume', true, 'continue')).toBeUndefined();
        const replacement = fixture();
        replacement.methods.display.canvas.inert = true;
        f.setEngine(replacement.engine);
        expect(f.methods.display.canvas.inert).toBe(false);
        expect(f.gate.getSnapshot()).toMatchObject({ canResume: false, restartReason: 'source-changed', sourceFile, waitingForRuntime: false });
        expect(f.gate.prepare(replacement.engine, 'inspect', true, 'inspect')).toBeDefined();
        expect(f.gate.getSnapshot().blocked).toBe(true);
        expect(f.gate.prepare(replacement.engine, 'resume', true, 'continue')).toBeUndefined();
        expect(f.gate.prepare(replacement.engine, 'autoplay')).toBeUndefined();
        expect(f.gate.prepare(replacement.engine, 'play from start', true)).toBeDefined();
        expect(replacement.methods.display.canvas.inert).toBe(true);
    });

    it('releases only the Flow suspension while a saved transfer restores', async () => {
        const path = '/scenes/intro.zerith';
        const next = fixture();
        const f = fixture(() => ({ current: () => true, prepare: () => ({ current: () => true, restore: ({ allowReplay }) => {
            expect(f.gate.getSnapshot()).toMatchObject({ blocked: true, transferReady: false, transferring: true });
            expect(allowReplay()).toBe(true);
            expect(next.methods.display.canvas.inert).toBe(true);
            expect(f.gate.prepare(next.engine, 'explicit play', true)).toBeUndefined();
            return Promise.resolve(true);
        } }) }));
        f.methods.isStarted = true;
        f.gate.refresh();
        f.source({ errors: [], pending: true, sourceFile: path });
        f.revision(path);
        f.source({ errors: [], pending: false });
        f.setEngine(next.engine);
        expect(f.gate.getSnapshot().transferReady).toBe(true);
        expect(f.gate.prepare(next.engine, 'step over', true, 'continue')).toBeUndefined();
        await expect(f.gate.resumeTransfer(next.engine)).resolves.toBe(true);
        expect(next.methods.display.canvas.inert).toBe(false);
        expect(f.gate.getSnapshot().blocked).toBe(false);
    });

    it.each([
        ['a settled revision from the same draft', true, true, 1],
        ['a different Writer draft', false, true, 1],
        ['an unowned revision with a source link', true, false, 1],
        ['a revision jump from the same source', true, true, 2],
    ] as const)('checks continuity across %s', (_description, samePath, settled, delta) => {
        const path = '/scenes/intro.zerith';
        const replacement = fixture();
        let saved = false;
        const prepare = vi.fn(() => saved ? { current: () => true, restore: () => Promise.resolve(true) } : undefined);
        const f = fixture(() => ({ current: () => true, prepare }));
        f.methods.isStarted = true;
        f.gate.refresh();
        f.source({ errors: [], pending: true, sourceFile: path });
        f.revision(path);
        f.source({ errors: [], pending: false });
        f.setEngine(replacement.engine);
        expect(f.gate.getSnapshot().transferReady).toBe(false);

        const secondPath = samePath ? path : '/scenes/other.zerith';
        f.source({ errors: [], pending: true, sourceFile: secondPath });
        f.revision(secondPath, settled ? secondPath : '', delta);
        f.source({ errors: [], pending: false });
        saved = true;
        const next = fixture();
        f.setEngine(next.engine);
        expect(f.gate.getSnapshot().transferReady).toBe(samePath && settled && delta === 1);
        expect(f.gate.getSnapshot().restartReason).toBe('source-changed');
    });

    it('retires a cancelled transfer even when its pending work has not returned', async () => {
        const path = '/scenes/intro.zerith';
        let finish!: (value: boolean) => void;
        let signal!: AbortSignal;
        const pending = new Promise<boolean>(resolve => { finish = resolve; });
        const f = fixture(() => ({ current: () => true, prepare: () => ({ current: () => true, restore: request => {
            signal = request.signal;
            return pending;
        } }) }));
        f.methods.isStarted = true;
        f.gate.refresh();
        f.source({ errors: [], pending: true, sourceFile: path });
        f.revision(path);
        f.source({ errors: [], pending: false });
        const replacement = fixture();
        f.setEngine(replacement.engine);
        const restore = f.gate.resumeTransfer(replacement.engine);
        f.setGeneration();
        const next = fixture();
        f.setEngine(next.engine);
        expect(signal.aborted).toBe(true);
        const play = f.gate.prepare(next.engine, 'play new project', true)!;
        expect(play).toBeDefined();
        finish(true);
        await expect(restore).resolves.toBe(false);
        expect(f.gate.isCurrent(play)).toBe(true);
    });

    it('keeps an unsettled presentation fenced even if the compiled scene matches', () => {
        const f = fixture();
        f.methods.isStarted = true;
        f.methods.flow.currentPresentationSettled = false;
        f.gate.refresh();
        f.source({ errors: [], pending: true, sourceFile: '/scenes/intro.zerith' });
        f.methods.flow.currentPresentationSettled = true;
        f.source({ errors: [], pending: false });
        expect(f.gate.getSnapshot()).toMatchObject({ canResume: false, restartReason: 'position-unavailable' });
        expect(f.gate.prepare(f.engine, 'resume', true, 'continue')).toBeUndefined();
    });

    it('retains the changed source link when no live run owns the position', () => {
        const f = fixture();
        f.source({ errors: [], pending: true, sourceFile: '/scenes/comments.zerith' });
        f.source({ errors: [], pending: false });
        f.revision('/scenes/changed.zerith');
        f.setEngine(fixture().engine);
        expect(f.gate.getSnapshot()).toMatchObject({ canResume: false, restartReason: 'source-changed', sourceFile: '/scenes/changed.zerith' });
    });

    it('freshly checks mutable validation state and refuses invalid execution', () => {
        const f = fixture();
        f.flush.mockImplementation(() => { f.source({ errors: ['External schema state changed.'], pending: false }); });
        expect(f.gate.prepare(f.engine, 'step', true)).toBeUndefined();
        expect(f.gate.getSnapshot().errors).toEqual(['External schema state changed.']);
        expect(f.methods.pause).toHaveBeenCalledOnce();
        expect(f.release()).not.toHaveBeenCalled();
    });

    it('refuses the previous engine projection if a fresh flush changes executable commands', () => {
        const f = fixture();
        f.flush.mockImplementation(f.revision);
        expect(f.gate.prepare(f.engine, 'play', true)).toBeUndefined();
        expect(f.gate.getSnapshot().blocked).toBe(false);
    });

    it('keeps a source-owned pause across semantic reload and replacement engines', () => {
        const f = fixture();
        const token = f.gate.prepare(f.engine, 'play', true)!;
        f.source({ errors: [], pending: true });
        f.source({ errors: [], pending: false });
        f.revision();
        const oldRelease = f.release();
        const next = fixture();
        f.setEngine(next.engine);
        expect(oldRelease).toHaveBeenCalledOnce();
        expect(next.methods.pause).toHaveBeenCalledOnce();
        expect(f.gate.isCurrent(token)).toBe(false);
        expect(f.gate.prepare(f.engine, 'old engine', true)).toBeUndefined();
        f.setEngine();
        expect(f.gate.getSnapshot().blocked).toBe(true);
    });

    it('preserves JSON hot-reload autoplay and clears source pause ownership on another project generation', () => {
        const f = fixture();
        const token = f.gate.prepare(f.engine, 'play', true)!;
        f.revision();
        expect(f.gate.isCurrent(token)).toBe(false);
        expect(f.gate.getSnapshot().blocked).toBe(false);
        expect(f.methods.pause).not.toHaveBeenCalled();
        expect(f.gate.prepare(f.engine, 'hot-reload autoplay')).toBeDefined();
        f.source({ errors: [], pending: true });
        f.source({ errors: [], pending: false });
        const release = f.release();
        f.setGeneration();
        expect(f.gate.getSnapshot().blocked).toBe(false);
        expect(release).toHaveBeenCalledOnce();
        expect(f.gate.prepare(f.engine, 'old project engine', true)).toBeUndefined();
        const next = fixture();
        f.setEngine(next.engine);
        expect(next.methods.pause).not.toHaveBeenCalled();
        expect(f.gate.prepare(next.engine, 'new project autoplay')).toBeDefined();
    });

    it('refuses project changes during fresh validation even if previewRevision stays equal', () => {
        const f = fixture();
        f.flush.mockImplementation(f.setGeneration);
        expect(f.gate.prepare(f.engine, 'play', true)).toBeUndefined();
    });

    it('destroys a runtime without suspension support rather than releasing unsafe playback', () => {
        let source = { errors: [] as string[], pending: false };
        const methods = { destroy: vi.fn(), flow: {}, pause: vi.fn(), setInputEnabled: vi.fn(), stop: vi.fn() };
        const engine = methods as unknown as Engine;
        const gate = createPreviewSourceGate({ engine: () => engine, flush: vi.fn(), generation: () => 1, previewRevision: () => 0, source: () => source });
        source = { errors: [], pending: true };
        gate.refresh();
        expect(methods.stop).toHaveBeenCalledOnce();
        expect(methods.destroy).toHaveBeenCalledOnce();
        source = { errors: [], pending: false };
        expect(gate.prepare(engine, 'resume', true)).toBeUndefined();
        expect(gate.getSnapshot().errors.join('\n')).toContain('cannot safely pause');
        expect(methods.destroy).toHaveBeenCalledOnce();
    });

    it('blocks command dispatch after flow:command, including reset/start/resume/step bypasses', async () => {
        let source = { errors: [] as string[], pending: false };
        const execute = vi.fn(() => Promise.resolve());
        const script = [{ type: 'probe' }, { type: 'probe' }];
        const events = { emit: vi.fn((name: string) => { if (name === 'flow:command') { source = { errors: [], pending: true }; gate.refresh(); } }) };
        const scenes = { currentIndex: 0, currentSceneName: 'intro', getCommandAt: (index: number) => script[index], getLastOriginalIndex: (index: number) => index, scriptLength: 2 };
        const flow = new FlowManager({ events, handlers: new Map([['probe', { autoNext: true, execute, type: 'probe' }]]), logger: { error: vi.fn(), warn: vi.fn() }, scenes } as unknown as ConstructorParameters<typeof FlowManager>[0]);
        const engine = { flow, pause: () => flow.pause(), setInputEnabled: vi.fn() } as unknown as Engine;
        const gate = createPreviewSourceGate({ engine: () => engine, flush: vi.fn(), generation: () => 1, previewRevision: () => 0, source: () => source });
        flow.start();
        await Promise.resolve();
        expect(execute).not.toHaveBeenCalled();
        flow.stop(); flow.start(); flow.resume(); flow.step();
        await Promise.resolve();
        expect(execute).not.toHaveBeenCalled();
        source = { errors: [], pending: false }; gate.refresh();
        await Promise.resolve();
        expect(execute).not.toHaveBeenCalled();
        events.emit.mockImplementation(() => {});
        gate.prepare(engine, 'explicit resume', true);
        flow.start();
        await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(2));
        flow.destroy();
    });

    it('pauses in the real draft publication before tab subscribers see new text, without React effects', () => {
        const path = '/gate/scenes/intro.zerith';
        const text = 'aria: "Ready" [lineId="gate-line"]\n';
        const record = compileSceneDocument(path, text);
        expect(record.result.success).toBe(true);
        useProjectStore.setState({ activeFile: path, previewRevision: 1, projectGeneration: 100, projectPath: '/gate', sceneDocuments: { [sceneDocumentKey(path)]: record }, scenePaths: { intro: path } });
        useWorkbenchStore.getState().openOrFocusTab({ id: 'gate-source', kind: 'script', path, textContent: text, title: 'intro' });
        const f = fixture();
        f.methods.isStarted = true;
        useEngineBridgeStore.getState().setEngine(f.engine);
        getPreviewSourceGate();
        expect(preparePreviewExecution(f.engine, 'baseline', true)).toBeDefined();
        f.methods.pause.mockClear();
        f.methods.setInputEnabled.mockClear();
        const observeTab = vi.fn(() => {
            expect(f.methods.pause).toHaveBeenCalledOnce();
            expect(f.methods.setInputEnabled).toHaveBeenCalledWith(false);
            expect(getPreviewSourceGate().pending).toBe(true);
        });
        const unsubscribe = useWorkbenchStore.subscribe(observeTab);
        try {
            const playtestRequest = {};
            expect(preparePlaytestExecution(f.engine, playtestRequest)).toBeDefined();
            queueSceneDocumentText(path, `# only a comment\n${text}`);
            expect(observeTab).toHaveBeenCalledOnce();
            unsubscribe();
            flushSceneDocument(path, 'idle');
            const { previewRevision, treeRevision } = useProjectStore.getState();
            useProjectStore.getState().setProjectFiles([], true);
            expect(useProjectStore.getState()).toMatchObject({ previewRevision, treeRevision: treeRevision + 1 });
            expect(getPreviewSourceGate()).toMatchObject({ blocked: true, canResume: true, errors: [], pending: false });
            expect(preparePreviewExecution(f.engine, 'automatic replay')).toBeUndefined();
            expect(preparePlaytestExecution(f.engine, playtestRequest)).toBeUndefined();
            expect(preparePreviewExecution(f.engine, 'explicit resume', true, 'continue')).toBeDefined();
            queueSceneDocumentText(path, 'aria: "Unclosed');
            flushSceneDocument(path, 'idle');
            expect(getPreviewSourceGate().errors.length).toBeGreaterThan(0);
            useEngineBridgeStore.getState().setEngine(undefined);
            queueSceneDocumentText(path, text);
            flushSceneDocument(path, 'idle');
            const replacement = fixture();
            useEngineBridgeStore.getState().setEngine(replacement.engine);
            expect(preparePlaytestExecution(replacement.engine, playtestRequest)).toBeUndefined();
            expect(preparePlaytestExecution(replacement.engine, {})).toBeDefined();
        } finally {
            unsubscribe();
            useEngineBridgeStore.getState().setEngine(undefined);
            useWorkbenchStore.getState().clearTabs();
            useProjectStore.getState().setProject(undefined, []);
        }
    });
});
