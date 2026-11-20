import type { Engine } from '@zeffuro/zerith-core';

import { describe, expect, it, vi } from 'vitest';

vi.mock('@zeffuro/zerith-core', () => ({ deepClone: structuredClone, WEATHER_PRESET_DEFAULTS: {} }));

import { FlowManager } from '../../../../core/src/managers/FlowManager';
import { useProjectStore } from '../../store/storeBootstrap';
import { useEngineBridgeStore } from '../../store/useEngineBridgeStore';
import { useWorkbenchStore } from '../../store/useWorkbenchStore';
import { createPreviewSourceGate, getPreviewSourceGate, preparePlaytestExecution, preparePreviewExecution } from '../previewSourceGate';
import { flushSceneDocument } from '../sceneDocuments/compilation';
import { queueSceneDocumentText } from '../sceneDocuments/drafts';
import { compileSceneDocument, sceneDocumentKey } from '../sceneDocuments/reader';

function fixture() {
    let source = { errors: [] as string[], pending: false };
    let generation = 1;
    let treeRevision = 0;
    let release!: () => void;
    const engine = {
        flow: { acquireSuspension: vi.fn(() => { release = vi.fn(); return release; }) },
        pause: vi.fn(),
        setInputEnabled: vi.fn(),
    };
    let current = engine as unknown as Engine | undefined;
    const flush = vi.fn();
    const gate = createPreviewSourceGate({ engine: () => current, flush, generation: () => generation, source: () => source, treeRevision: () => treeRevision });
    return {
        engine: engine as unknown as Engine, flush, gate, methods: engine, release: () => release,
        revision: () => { treeRevision++; gate.refresh(); },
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

    it('refuses project changes during fresh validation even if treeRevision stays equal', () => {
        const f = fixture();
        f.flush.mockImplementation(f.setGeneration);
        expect(f.gate.prepare(f.engine, 'play', true)).toBeUndefined();
    });

    it('destroys a runtime without suspension support rather than releasing unsafe playback', () => {
        let source = { errors: [] as string[], pending: false };
        const methods = { destroy: vi.fn(), flow: {}, pause: vi.fn(), setInputEnabled: vi.fn(), stop: vi.fn() };
        const engine = methods as unknown as Engine;
        const gate = createPreviewSourceGate({ engine: () => engine, flush: vi.fn(), generation: () => 1, source: () => source, treeRevision: () => 0 });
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
        const gate = createPreviewSourceGate({ engine: () => engine, flush: vi.fn(), generation: () => 1, source: () => source, treeRevision: () => 0 });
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
        useProjectStore.setState({ activeFile: path, projectGeneration: 100, projectPath: '/gate', sceneDocuments: { [sceneDocumentKey(path)]: record }, scenePaths: { intro: path }, treeRevision: 1 });
        useWorkbenchStore.getState().openOrFocusTab({ id: 'gate-source', kind: 'script', path, textContent: text, title: 'intro' });
        const f = fixture();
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
            expect(getPreviewSourceGate()).toMatchObject({ blocked: true, errors: [], pending: false });
            expect(preparePreviewExecution(f.engine, 'automatic replay')).toBeUndefined();
            expect(preparePlaytestExecution(f.engine, playtestRequest)).toBeUndefined();
            expect(preparePreviewExecution(f.engine, 'explicit resume', true)).toBeDefined();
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
