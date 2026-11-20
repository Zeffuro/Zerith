import type { Engine } from '@zeffuro/zerith-core';

import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    bridgeListeners: new Set<() => void>(), engine: undefined as Engine | undefined,
    expand: vi.fn(), openJson: vi.fn<(file: string, options: unknown, owns?: () => boolean) => Promise<void>>(),
    openWriter: vi.fn<(file: string, view: string, owns?: () => boolean) => Promise<boolean>>(),
    path: vi.fn(), paused: vi.fn(),
    project: { activeFile: undefined as string | undefined, manifest: { scenes: { A: 'a.json', B: 'b.json' } }, projectGeneration: 1, projectPath: '/project', treeRevision: 1 },
    projectListeners: new Set<() => void>(),
}));
vi.mock('../../store/storeBootstrap', () => ({ useProjectStore: {
    getState: () => ({ ...mocks.project, expandToPath: mocks.expand }),
    subscribe: (listener: () => void) => { mocks.projectListeners.add(listener); return () => mocks.projectListeners.delete(listener); },
} }));
vi.mock('../../store/useEngineBridgeStore', () => ({ useEngineBridgeStore: {
    getState: () => ({ engine: mocks.engine }),
    subscribe: (listener: () => void) => { mocks.bridgeListeners.add(listener); return () => mocks.bridgeListeners.delete(listener); },
} }));
vi.mock('../../store/useEditorStore', () => ({ useEditorStore: { getState: () => ({ breakpoints: { '/project/a.json': [0] }, setActiveExecutionPath: mocks.path, setPlaybackPaused: mocks.paused }) } }));
vi.mock('../../services/openProjectEntry', () => ({ openJsonEntry: mocks.openJson }));
vi.mock('../../services/sceneDocuments/open', () => ({ openWriterSceneDocument: mocks.openWriter }));

import { EventBus } from '../../../../core/src/managers/EventBus';
import { claimDebugExecution } from '../../services/debugExecutionScope';
import { attachLegacyDebugBridge } from '../useDebugBridge';

beforeEach(() => {
    vi.clearAllMocks(); mocks.bridgeListeners.clear(); mocks.projectListeners.clear();
    mocks.project = { activeFile: undefined, manifest: { scenes: { A: 'a.json', B: 'b.json' } }, projectGeneration: 1, projectPath: '/project', treeRevision: 1 };
});
function fixture() {
    const events = new EventBus(), flow = { isRestoringPresentation: false }, pause = vi.fn();
    const engine = { events, flow, pause } as unknown as Engine;
    mocks.engine = engine;
    const dispose = attachLegacyDebugBridge(engine, { current: '/project/a.json' });
    return { dispose, engine, events, flow, pause };
}

it('keeps legacy root pauses and suppresses them only while source debugging owns execution', () => {
    const h = fixture();
    try {
        h.events.emit('flow:command', 'A', 0); expect(h.pause).toHaveBeenCalledOnce();
        const scope = claimDebugExecution(h.engine); mocks.path.mockClear();
        h.events.emit('flow:command', 'A', 0); h.events.emit('flow:paused', 'A', 0);
        expect(mocks.path).not.toHaveBeenCalled(); expect(h.pause).toHaveBeenCalledOnce(); expect(mocks.paused).not.toHaveBeenCalled();
        scope.dispose(); h.events.emit('flow:command', 'A', 0); expect(h.pause).toHaveBeenCalledTimes(2);
    } finally { h.dispose(); }
});

it.each(['debug-ABA', 'engine-ABA', 'project-ABA', 'detach'] as const)('fences an older async scene opener across %s', async change => {
    const h = fixture(), publish = vi.fn(); let finish!: () => void;
    mocks.openJson.mockImplementationOnce((_file, _options, owns) => new Promise<void>(resolve => { finish = () => { if (owns?.()) publish(); resolve(); }; }));
    try {
        h.events.emit('flow:scene_entered', 'A', 0); expect(mocks.openJson).toHaveBeenCalledOnce();
        if (change === 'debug-ABA') claimDebugExecution(h.engine).dispose();
        if (change === 'engine-ABA') { mocks.engine = undefined; for (const listener of mocks.bridgeListeners) listener(); mocks.engine = h.engine; }
        if (change === 'project-ABA') { mocks.project.treeRevision++; for (const listener of mocks.projectListeners) listener(); mocks.project.treeRevision--; }
        if (change === 'detach') h.dispose();
        mocks.path.mockClear(); finish(); await Promise.resolve(); await Promise.resolve();
        expect(publish).not.toHaveBeenCalled(); expect(mocks.path).not.toHaveBeenCalled();
    } finally { h.dispose(); }
    expect(mocks.bridgeListeners.size).toBe(0); expect(mocks.projectListeners.size).toBe(0);
});

it('preserves a newer scene opener when the older read completes later', async () => {
    const finish: (() => void)[] = [], h = fixture(), published: string[] = [];
    mocks.openJson.mockImplementation((file, _options, owns) => new Promise<void>(resolve => { finish.push(() => { if (owns?.()) published.push(file); resolve(); }); }));
    try {
        h.events.emit('flow:scene_entered', 'A', 0); h.events.emit('flow:scene_entered', 'B', 0);
        finish[1](); finish[0](); await Promise.resolve(); await Promise.resolve();
        expect(published).toEqual(['/project/b.json']);
    } finally { h.dispose(); }
});

it('does not intercept quiet replay or open scenes for it', () => {
    const h = fixture();
    try {
        h.flow.isRestoringPresentation = true;
        h.events.emit('flow:command', 'A', 0); h.events.emit('flow:scene_entered', 'A', 0);
        expect(h.pause).not.toHaveBeenCalled(); expect(mocks.path).not.toHaveBeenCalled(); expect(mocks.openJson).not.toHaveBeenCalled();
    } finally { h.dispose(); }
});

it('retires old bus publications across engine ABA and cleans its captured bus after pointer replacement', () => {
    const h = fixture();
    mocks.engine = undefined; for (const listener of mocks.bridgeListeners) listener(); mocks.engine = h.engine;
    h.events.emit('flow:command', 'A', 0); expect(mocks.path).not.toHaveBeenCalled(); expect(h.pause).not.toHaveBeenCalled();
    Reflect.set(h.engine, 'events', new EventBus()); h.dispose();
    h.events.emit('flow:command', 'A', 0); expect(mocks.path).not.toHaveBeenCalled();
    expect(mocks.bridgeListeners.size).toBe(0); expect(mocks.projectListeners.size).toBe(0);
});

it('does not apply an old numeric pause after cursor publication starts source debugging', () => {
    const h = fixture(); let scope: ReturnType<typeof claimDebugExecution> | undefined;
    try {
        mocks.path.mockImplementationOnce(() => { scope = claimDebugExecution(h.engine); });
        h.events.emit('flow:command', 'A', 0); expect(h.pause).not.toHaveBeenCalled();
    } finally { scope?.dispose(); h.dispose(); }
});

it.each(['flow:scene_entered', 'flow:paused', 'flow:resumed'] as const)('fences %s publications across a debug claim/dispose inside the cursor callback', event => {
    const h = fixture();
    try {
        mocks.path.mockImplementationOnce(() => { claimDebugExecution(h.engine).dispose(); });
        h.events.emit(event, 'A', 0);
        expect(mocks.openJson).not.toHaveBeenCalled(); expect(mocks.paused).not.toHaveBeenCalled();
    } finally { h.dispose(); }
});

it('checks live project ownership before an earlier project subscriber reenters the old bus', () => {
    mocks.projectListeners.add(() => { h.events.emit('flow:command', 'A', 0); });
    const h = fixture();
    try {
        mocks.project = { ...mocks.project, projectGeneration: 2, projectPath: '/Other' };
        for (const listener of mocks.projectListeners) listener();
        expect(mocks.path).not.toHaveBeenCalled(); expect(h.pause).not.toHaveBeenCalled();
    } finally { h.dispose(); }
});

it('preserves a newer resumed notification when it reenters an older pause publication', () => {
    const h = fixture();
    try {
        mocks.path.mockImplementationOnce(() => { h.events.emit('flow:resumed', 'A', 1); });
        h.events.emit('flow:paused', 'A', 0); expect(mocks.paused.mock.calls).toEqual([[false]]);
    } finally { h.dispose(); }
});

it('passes the same ownership fence into the real Writer opener boundary', () => {
    mocks.project.manifest.scenes.A = 'a.zerith';
    const h = fixture();
    try {
        mocks.openWriter.mockResolvedValueOnce(true); h.events.emit('flow:scene_entered', 'A', 0);
        const owns = mocks.openWriter.mock.calls[0][2]; expect(owns?.()).toBe(true);
        claimDebugExecution(h.engine).dispose(); expect(owns?.()).toBe(false);
    } finally { h.dispose(); }
});

it.each([false, true])('focuses the Writer editor only after a successful current open; cancelled=%s', async cancelled => {
    mocks.project.manifest.scenes.A = 'a.zerith';
    const dispatch = vi.fn(), h = fixture(); let finish!: (opened: boolean) => void;
    vi.stubGlobal('dispatchEvent', dispatch);
    mocks.openWriter.mockImplementationOnce(() => new Promise<boolean>(resolve => { finish = resolve; }));
    try {
        h.events.emit('flow:scene_entered', 'A', 0); if (cancelled) claimDebugExecution(h.engine).dispose();
        finish(true); await Promise.resolve(); await Promise.resolve();
        expect(dispatch).toHaveBeenCalledTimes(cancelled ? 0 : 1);
    } finally { h.dispose(); vi.unstubAllGlobals(); }
});
