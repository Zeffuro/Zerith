import type { Engine, Script } from '@zeffuro/zerith-core';

import { SchemaRegistry } from '@zeffuro/zerith-core/schemas';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ReadAnalyticsProject } from '../readAnalyticsOwnership';

import { ReadProgressManager } from '../../../../core/src/managers/ReadProgressManager';
import { bindPreviewReadScope, createPreviewReadScope, getPreviewReadStatus } from '../previewReadScope';
import { createReadAnalyticsCollector } from '../readProgressAnalyticsCollector';

const mocks = vi.hoisted(() => {
    const bridge: { engine?: Engine; previewSourceFile?: string } = {};
    return { bridge, flush: vi.fn(), parse: vi.fn(), project: {} as ReadAnalyticsProject,
        workbench: { activeTabId: 'tab', tabs: [] as { dirty?: boolean; id: string; kind: 'json' | 'macros' | 'manifest' | 'script'; path: string; savedTextContent?: string; textContent?: string; title: string }[] } };
});
vi.mock('../../store/storeBootstrap', () => ({ useProjectStore: { getState: () => mocks.project } }));
vi.mock('../../store/useEngineBridgeStore', () => ({ useEngineBridgeStore: { getState: () => mocks.bridge } }));
vi.mock('../../store/useWorkbenchStore', () => ({ useWorkbenchStore: { getState: () => mocks.workbench } }));
vi.mock('../sceneDocuments/compilation', () => ({ flushProjectSceneDocuments: mocks.flush }));
vi.mock('@zeffuro/zerith-core/source', () => ({ parseSceneSource: mocks.parse }));

const line = (lineId = 'shared'): Script[number] => ({ lineId, speaker: '', text: 'Source', type: 'dialogue' });
const key = '/Game/a.zerith';
const declaration = () => ({ routes: [{ ending: { lineId: 'shared', unit: { kind: 'scene' as const, name: 'A' } }, id: 'ending', label: 'Ending' }] });
let detach: (() => void) | undefined;
let storageRead: ((key: string) => void) | undefined;
let manager: ReadProgressManager;
let getItem: ReturnType<typeof vi.fn<(key: string) => string | undefined>>;
let collector: ReturnType<typeof createReadAnalyticsCollector>;
let original = SchemaRegistry.get('dialogue')!;
async function fixture() {
    const commands = [line()];
    mocks.project = { activeFile: key, macros: { A: [line()] }, manifest: { id: 'game' }, projectGeneration: 1, projectPath: '/Game',
        sceneDocuments: { [key]: { epoch: 1, path: key, result: { scene: { commands }, success: true }, revision: 1, schemaRevision: SchemaRegistry.revision, status: 'settled', text: 'source' } as never },
        scenePaths: { A: key }, scenes: { A: commands }, treeRevision: 1 };
    mocks.workbench = { activeTabId: 'tab', tabs: [{ id: 'tab', kind: 'script', path: key, textContent: 'source', title: 'A' }] };
    const project = mocks.project, scope = (await createPreviewReadScope('/Game', project.manifest!, () => mocks.project.projectPath === project.projectPath && mocks.project.projectGeneration === project.projectGeneration && mocks.project.manifest === project.manifest))!;
    const values = new Map<string, string>();
    getItem = vi.fn((key: string) => { storageRead?.(key); return values.get(key); });
    manager = new ReadProgressManager({ getItem, removeItem: key => { values.delete(key); }, setItem: (key, value) => { values.set(key, value); } }, undefined, 'legacy', { authoredStorageKey: scope.options.authoredReadStorageKey });
    manager.markReadAuthored({ lineId: 'shared', unit: { kind: 'scene', name: 'A' } });
    mocks.bridge = { engine: { readProgress: manager, scenes: {} } as unknown as Engine, previewSourceFile: key };
    detach = bindPreviewReadScope(mocks.bridge.engine!, scope); getItem.mockClear(); collector = createReadAnalyticsCollector();
}
beforeEach(async () => { storageRead = undefined; vi.clearAllMocks(); original = SchemaRegistry.get('dialogue')!; await fixture(); });
afterEach(() => { collector.dispose(); detach?.(); vi.restoreAllMocks(); vi.unstubAllGlobals(); if (SchemaRegistry.get('dialogue') !== original) SchemaRegistry.register('dialogue', original); });

describe('manual owned editor read analytics collection', () => {
    it.each(['macros', 'script'] as const)('accepts a clean %s projection that retains only saved raw file bytes', kind => {
        mocks.workbench.tabs.push({ id: 'projection', kind, path: '/Game/data.json', savedTextContent: '{}', title: 'Projection' });
        const snapshot = collector.refresh();
        expect(snapshot?.sourceStatus).toBe('ready'); expect(snapshot?.report).toBeDefined(); expect(getItem).toHaveBeenCalled();
        expect(mocks.parse).not.toHaveBeenCalled(); expect(mocks.flush).not.toHaveBeenCalled();
        Reflect.set(mocks.workbench.tabs[1], 'textContent', 'new text');
        expect(collector.getSnapshot()).toBeUndefined();
    });
    it.each(['dirty', 'draft', 'divergent'] as const)('still refuses an absent-text projection with a genuine %s edit', edit => {
        const tab = { id: 'projection', kind: 'macros' as const, path: '/Game/macros.json', savedTextContent: '{}', title: 'Macros' };
        if (edit === 'dirty') Reflect.set(tab, 'dirty', true);
        if (edit === 'draft') Reflect.set(tab, 'jsonEditorDraft', { basis: 'projection', session: {}, text: '{invalid' });
        if (edit === 'divergent') Reflect.set(tab, 'textContent', '{invalid');
        mocks.workbench.tabs.push(tab);
        expect(collector.refresh()?.sourceStatus).toBe('unavailable'); expect(getItem).not.toHaveBeenCalled();
    });
    it.each(['json', 'manifest'] as const)('keeps missing raw file text unavailable on a %s tab', kind => {
        mocks.workbench.tabs.push({ id: 'file', kind, path: '/Game/game.json', savedTextContent: '{}', title: 'Manifest' });
        expect(collector.refresh()?.sourceStatus).toBe('unavailable'); expect(getItem).not.toHaveBeenCalled();
    });

    it.each(['file', 'projection'] as const)('refuses a clean tab with an unvalidated %s JSON draft before progress IO', basis => {
        mocks.workbench.tabs.push({ dirty: false, id: 'json', kind: 'script', path: '/Game/data.json', savedTextContent: '{}', textContent: '{}', title: 'Draft' });
        Reflect.set(mocks.workbench.tabs[1], 'jsonEditorDraft', { basis, session: {}, text: '{invalid' });
        const snapshot = collector.refresh();
        expect(snapshot?.sourceStatus).toBe('unavailable'); expect(snapshot?.report).toBeUndefined();
        expect(getItem).not.toHaveBeenCalled(); expect(mocks.parse).not.toHaveBeenCalled(); expect(mocks.flush).not.toHaveBeenCalled();
    });
    it.each(['scene', 'macro', 'manifest'] as const)('recognizes a generic JSON tab backing the %s source', source => {
        const path = source === 'scene' ? '/Game/scene.data' : (source === 'macro' ? '/Game/macros.data' : '/Game/game.json');
        if (source === 'scene') mocks.project.scenePaths = { A: path };
        if (source === 'macro') Reflect.set(mocks.project.manifest!, 'macros', '/macros.data');
        mocks.workbench.tabs.push({ dirty: false, id: 'json', kind: 'json', path, savedTextContent: '{}', textContent: '{}', title: 'Source' });
        const session = {}; Object.defineProperty(session, 'opaque', { get: () => { throw new Error('Opaque session was traversed.'); } });
        Reflect.set(mocks.workbench.tabs[1], 'jsonEditorDraft', { basis: 'file', session, text: '{invalid' });
        expect(collector.refresh()?.sourceStatus).toBe('unavailable'); expect(getItem).not.toHaveBeenCalled();
    });
    it.each(['basis', 'session', 'text'])('does not execute a draft %s accessor', field => {
        const draft = { basis: 'file', session: {}, text: '{}' }, getter = vi.fn();
        Object.defineProperty(draft, field, { get: getter });
        mocks.workbench.tabs.push({ id: 'manifest', kind: 'manifest', path: '/Game/game.json', textContent: '{}', title: 'Manifest' });
        Reflect.set(mocks.workbench.tabs[1], 'jsonEditorDraft', draft);
        expect(collector.refresh()?.sourceStatus).toBe('unavailable'); expect(getItem).not.toHaveBeenCalled(); expect(getter).not.toHaveBeenCalled();
    });
    it.each(['text', 'prototype'])('retires a captured unavailable draft after its %s changes', change => {
        const draft = { basis: 'file', session: {}, text: '{invalid' };
        mocks.workbench.tabs.push({ id: 'manifest', kind: 'manifest', path: '/Game/game.json', textContent: '{}', title: 'Manifest' });
        Reflect.set(mocks.workbench.tabs[1], 'jsonEditorDraft', draft);
        expect(collector.refresh()?.sourceStatus).toBe('unavailable');
        if (change === 'text') draft.text = '{new'; else Object.setPrototypeOf(draft, {});
        expect(collector.getSnapshot()).toBeUndefined();
    });
    it('retires storage callbacks publishing a JSON draft without changing saved projection text', () => {
        mocks.workbench.tabs.push({ id: 'manifest', kind: 'manifest', path: '/Game/game.json', savedTextContent: '{}', textContent: '{}', title: 'Manifest' });
        storageRead = () => { Reflect.set(mocks.workbench.tabs[1], 'jsonEditorDraft', { basis: 'file', session: {}, text: '{invalid' }); };
        expect(collector.refresh()).toBeUndefined(); expect(collector.getSnapshot()).toBeUndefined();
    });
    it('does not treat an unrelated asset draft as authored JSON source', () => {
        mocks.workbench.tabs.push({ id: 'asset', kind: 'json', path: '/Game/theme.json', textContent: '{}', title: 'Theme' });
        const getter = vi.fn(); Object.defineProperty(mocks.workbench.tabs[1], 'jsonEditorDraft', { get: getter });
        expect(collector.refresh()?.sourceStatus).toBe('ready'); expect(getter).not.toHaveBeenCalled();
    });

    it('uses declared ending observations without legacy or coherent-playthrough inference', () => {
        const config = declaration(); Reflect.set(config.routes[0], 'required', [{ lineId: 'shared', unit: { kind: 'macro', name: 'A' } }]);
        Reflect.set(mocks.project.manifest!, 'readAnalytics', config);
        const snapshot = collector.refresh();
        expect(snapshot?.report?.units.map(unit => unit.markedIds)).toEqual([1, 0]);
        expect(snapshot?.declaredRoutes).toMatchObject({ configuration: 'ready', declaredCount: 1,
            routes: [{ endingObservation: 'observed', requirements: { observed: 1, status: 'not-observed', total: 2 } }], semantics: 'cumulative-global-read-markers' });
        expect(snapshot?.report?.groups).toHaveLength(1);
    });
    it('keeps base coverage when optional declarations are malformed or an accessor', () => {
        Reflect.set(mocks.project.manifest!, 'readAnalytics', { routes: [{}] });
        expect(collector.refresh()).toMatchObject({ authoredStatus: 'available', declaredRoutes: { configuration: 'invalid' }, report: { authored: { available: true } } });
        const getter = vi.fn(); Object.defineProperty(mocks.project.manifest!, 'readAnalytics', { configurable: true, enumerable: true, get: getter });
        expect(collector.refresh()).toMatchObject({ authoredStatus: 'available', declaredRoutes: { configuration: 'invalid' } }); expect(getter).not.toHaveBeenCalled();
    });
    it.each(['authored', 'legacy'])('drops nested declaration changes during %s storage without notifying observers', lane => {
        const config = declaration(); Reflect.set(mocks.project.manifest!, 'readAnalytics', config);
        const observer = vi.fn(); collector.subscribe(observer);
        storageRead = storageKey => { if ((lane === 'legacy') === (storageKey === 'legacy')) config.routes[0].ending.lineId = 'changed'; };
        expect(collector.refresh({ includeLegacy: lane === 'legacy' })).toBeUndefined(); expect(observer).not.toHaveBeenCalled(); expect(collector.getSnapshot()).toBeUndefined();
    });
    it('retires post-publication nested declaration edits and observed ABA', () => {
        const config = declaration(); Reflect.set(mocks.project.manifest!, 'readAnalytics', config);
        expect(collector.refresh()?.declaredRoutes.routes[0].endingObservation).toBe('observed');
        config.routes[0].label = 'Changed'; expect(collector.getSnapshot()).toBeUndefined();
        config.routes[0].label = 'Ending'; expect(collector.getSnapshot()).toBeUndefined();
    });
    it.each([1, 2, 3, 4, 5, 6])('rejects an actual declaration edit in owner callback position %s', async position => {
        const config = declaration(); Reflect.set(mocks.project.manifest!, 'readAnalytics', config);
        const scope = (await createPreviewReadScope('/Game', mocks.project.manifest!, () => true))!;
        let armed = false, calls = 0, mutated = false;
        detach?.(); detach = bindPreviewReadScope(mocks.bridge.engine!, { ...scope, current: () => {
            if (armed && ++calls === position) { config.routes[0].label = 'Changed in owner callback'; mutated = true; }
            return scope.current();
        } });
        const first = collector.refresh(); expect(first).toBeDefined(); armed = true;
        const current = collector.getSnapshot();
        if (mutated) expect(current).toBeUndefined(); else expect(current).toBe(first);
    });
    it('checks nested declaration capture callbacks before any progress IO', () => {
        const config = new Proxy(declaration(), { ownKeys: target => { mocks.project.projectGeneration++; return Reflect.ownKeys(target); } });
        Reflect.set(mocks.project.manifest!, 'readAnalytics', config);
        expect(collector.refresh()).toBeUndefined(); expect(getItem).not.toHaveBeenCalled();
    });
    it('keeps retirement observed by a nested getter after the outer callback restores source data', async () => {
        const scope = (await createPreviewReadScope('/Game', mocks.project.manifest!, () => true))!;
        let armed = false, inner: unknown, nested = false;
        detach?.(); detach = bindPreviewReadScope(mocks.bridge.engine!, { ...scope, current: () => {
            if (armed && !nested) {
                nested = true; mocks.project.scenes.A[0].lineId = 'changed'; inner = collector.getSnapshot();
                mocks.project.scenes.A[0].lineId = 'shared';
            }
            return true;
        } });
        expect(collector.refresh()).toBeDefined(); armed = true;
        expect(collector.getSnapshot()).toBeUndefined(); expect(inner).toBeUndefined(); expect(collector.getSnapshot()).toBeUndefined();
    });
    it('preserves a newer snapshot published inside an older getter owner callback', async () => {
        const scope = (await createPreviewReadScope('/Game', mocks.project.manifest!, () => true))!;
        let armed = false, newer: ReturnType<typeof collector.refresh>;
        detach?.(); detach = bindPreviewReadScope(mocks.bridge.engine!, { ...scope, current: () => {
            if (armed) { armed = false; newer = collector.refresh(); }
            return true;
        } });
        const first = collector.refresh(); expect(first).toBeDefined(); armed = true;
        expect(collector.getSnapshot()).toBeUndefined(); expect(newer).toBeDefined(); expect(newer).not.toBe(first);
        expect(collector.getSnapshot()).toBe(newer);
    });
    it('refuses excessive declaration inspection before progress IO', () => {
        const config = declaration(); config.routes[0].label = 'x'.repeat(1024 * 1024); Reflect.set(mocks.project.manifest!, 'readAnalytics', config);
        expect(() => collector.refresh()).toThrow('inspection size limit'); expect(getItem).not.toHaveBeenCalled();
    });
    it('checks the combined group budget before querying progress', () => {
        const config = { routes: Array.from({ length: 256 }, (_, index) => ({ ...declaration().routes[0], id: String(index) })) };
        Reflect.set(mocks.project.manifest!, 'readAnalytics', config);
        const snapshot = collector.refresh({ groups: [{ id: 'custom', label: 'Custom', required: [] }] });
        expect(snapshot?.issues.join(' ')).toContain('256-group'); expect(snapshot?.report).toBeUndefined(); expect(getItem).not.toHaveBeenCalled();
    });
    it('checks combined raw requirement occurrences before progress IO', () => {
        Reflect.set(mocks.project.manifest!, 'readAnalytics', declaration());
        const reference = { lineId: 'shared', unit: { kind: 'scene' as const, name: 'A' } };
        const snapshot = collector.refresh({ groups: [{ id: 'custom', label: 'Custom', required: Array.from({ length: 100_000 }, () => reference) }] });
        expect(snapshot?.issues.join(' ')).toContain('100,000-marker'); expect(snapshot?.report).toBeUndefined(); expect(getItem).not.toHaveBeenCalled();
    });
    it('collects actual canonical data without parsing, flushing, legacy reads or preview reattribution', () => {
        const observer = vi.fn(), schemas = vi.spyOn(SchemaRegistry, 'getCommandSchema'); collector.subscribe(observer);
        const snapshot = collector.refresh(); expect(snapshot?.authoredStatus).toBe('available'); expect(snapshot?.legacyStatus).toBe('not-requested');
        expect(snapshot?.report?.units.map(unit => unit.markedIds)).toEqual([1, 0]); expect(snapshot?.preview).toEqual({ sourceFile: key, tracking: 'untracked' });
        expect(snapshot?.report?.unknown.available).toBe(false); expect(collector.getSnapshot()).toBe(snapshot); expect(Object.isFrozen(snapshot?.report?.units)).toBe(true);
        expect(observer).toHaveBeenCalledOnce(); expect(getItem.mock.calls.every(call => call[0] !== 'legacy')).toBe(true); expect(mocks.parse).not.toHaveBeenCalled(); expect(mocks.flush).not.toHaveBeenCalled(); expect(schemas).not.toHaveBeenCalled();
    });
    it('uses current settled writer commands instead of an older retained projection', () => {
        mocks.project.scenes = { A: [line('old-projection')] }; const snapshot = collector.refresh();
        expect(snapshot?.report?.sites[0].lineId).toBe('shared'); expect(snapshot?.report?.units[0].markedIds).toBe(1);
    });
    it('keeps opaque plugin children and payload accessors opaque during source ownership capture', () => {
        const getter = vi.fn(), opaque = { type: 'plugin.payload' }; Object.defineProperty(opaque, 'commands', { get: getter });
        mocks.project.macros = { A: [line(), opaque] }; const snapshot = collector.refresh();
        expect(snapshot?.report?.opaqueCommands).toBe(1); expect(snapshot?.report?.units[1].trackableIds).toBe(1); expect(getter).not.toHaveBeenCalled();
    });
    it('counts a real authored preview unit while keeping the runtime synthetic preview hint untracked', () => {
        mocks.project.scenes = { ...mocks.project.scenes, preview: [line('authored-preview')] };
        manager.markReadAuthored({ lineId: 'authored-preview', unit: { kind: 'scene', name: 'preview' } });
        const snapshot = collector.refresh(); expect(snapshot?.report?.units.find(unit => unit.name === 'preview')).toMatchObject({ markedIds: 1, trackableIds: 1, tracking: 'authored' });
        expect(snapshot?.preview.tracking).toBe('untracked');
    });
    it('retires a nested known source mutation after publication even when root references and revision stay identical', () => {
        const first = collector.refresh(); expect(first?.report).toBeDefined(); mocks.project.scenes.A[0].lineId = 'edited-after-publication';
        expect(collector.getSnapshot()).toBeUndefined(); mocks.project.scenes.A[0].lineId = 'shared'; expect(collector.getSnapshot()).toBeUndefined();
    });
    it('never queries a foreign progress manager/default bucket installed before refresh', () => {
        const getItem = vi.fn((key: string) => key === 'zerith_read_progress:authored-v2' ? JSON.stringify({ lines: [['scene', 'A', 'shared']], version: 2 }) : undefined);
        const foreign = new ReadProgressManager({ getItem, removeItem: vi.fn(), setItem: vi.fn() }); getItem.mockClear();
        Reflect.set(mocks.bridge.engine!, 'readProgress', foreign);
        const snapshot = collector.refresh(); expect(snapshot?.authoredStatus).toBe('unavailable'); expect(getItem).not.toHaveBeenCalled();
    });
    it('keeps unavailable and valid-empty canonical lanes distinct', () => {
        Object.defineProperty(manager, 'getAllAuthored', { configurable: true, value: undefined });
        const absent = collector.refresh(); expect(absent?.authoredStatus).toBe('unavailable'); expect(absent?.report?.authored.available).toBe(false); expect(getItem).not.toHaveBeenCalled();
        Object.defineProperty(manager, 'getAllAuthored', { configurable: true, value: () => [] });
        const empty = collector.refresh(); expect(empty?.authoredStatus).toBe('available'); expect(empty?.report?.authored.markerCount).toBe(0);
    });
    it.each(['disabled', 'unbound', 'engine'])('does not touch the default authored bucket when %s', async mode => {
        if (mode === 'engine') mocks.bridge = {};
        else if (mode === 'unbound') detach?.();
        else { vi.stubGlobal('crypto', {}); const scope = (await createPreviewReadScope('/Game', mocks.project.manifest!, () => true))!; detach?.(); detach = bindPreviewReadScope(mocks.bridge.engine!, scope); }
        const snapshot = collector.refresh(); expect(snapshot?.authoredStatus).toBe(mode === 'disabled' ? 'disabled' : 'unavailable'); expect(snapshot?.report?.authored.available).toBe(false); expect(getItem).not.toHaveBeenCalled();
    });
    it.each(['pending', 'invalid', 'missing', 'schema', 'draft'])('reports %s source unavailable without progress IO, parse or flush', mode => {
        const record = mocks.project.sceneDocuments[key];
        switch (mode) {
            case 'draft': { mocks.workbench.tabs[0].textContent = 'pending source'; break; }
            case 'invalid': { Object.assign(record, { result: { success: false } }); break; }
            case 'missing': { mocks.project.sceneDocuments = {}; break; }
            case 'pending': { Object.assign(record, { result: undefined, status: 'pending' }); break; }
            case 'schema': { Object.assign(record, { schemaRevision: SchemaRegistry.revision - 1 }); break; }
        }
        const snapshot = collector.refresh(); expect(snapshot?.report).toBeUndefined(); const expected: Record<string, string> = { draft: 'pending', invalid: 'invalid', missing: 'unavailable', pending: 'pending', schema: 'unavailable' }; expect(snapshot?.sourceStatus).toBe(expected[mode]);
        expect(getItem).not.toHaveBeenCalled(); expect(mocks.parse).not.toHaveBeenCalled(); expect(mocks.flush).not.toHaveBeenCalled();
    });
    it.each(['script', 'macros', 'manifest'] as const)('does not pretend a dirty raw JSON %s buffer has been freshly validated', kind => {
        mocks.workbench.tabs.push({ dirty: true, id: 'json', kind, path: '/Game/data.json', savedTextContent: '{}', textContent: '{bad', title: 'Draft' });
        const snapshot = collector.refresh(); expect(snapshot?.sourceStatus).toBe('unavailable'); expect(snapshot?.report).toBeUndefined(); expect(getItem).not.toHaveBeenCalled();
    });
    it.each(['project', 'generation', 'manifest', 'engine', 'source', 'record', 'pending', 'draft', 'schema', 'in-place-source', 'in-place-record'])('retires storage callback changing %s without observer publication', change => {
        const observer = vi.fn(); collector.subscribe(observer);
        storageRead = () => {
            switch (change) {
                case 'draft': { mocks.workbench.tabs[0].textContent = 'changed'; break; }
                case 'engine': { mocks.bridge = { ...mocks.bridge, engine: {} as Engine }; break; }
                case 'generation': { mocks.project = { ...mocks.project, projectGeneration: 2 }; break; }
                case 'in-place-record': { Object.assign(mocks.project.sceneDocuments[key], { revision: 2 }); break; }
                case 'in-place-source': { mocks.project.scenes.A[0].lineId = 'changed'; break; }
                case 'manifest': { mocks.project = { ...mocks.project, manifest: { id: 'other' } }; break; }
                case 'pending': { Object.assign(mocks.project.sceneDocuments[key], { result: undefined, status: 'pending' }); break; }
                case 'project': { mocks.project = { ...mocks.project, projectPath: '/Other' }; break; }
                case 'record': { mocks.project.sceneDocuments = { ...mocks.project.sceneDocuments }; break; }
                case 'schema': { SchemaRegistry.register('dialogue', original.refine(() => true)); break; }
                case 'source': { mocks.project = { ...mocks.project, scenes: { A: [line('changed')] } }; break; }
            }
        };
        expect(collector.refresh()).toBeUndefined(); expect(collector.getSnapshot()).toBeUndefined(); expect(observer).not.toHaveBeenCalled();
    });
    it('requires the exact scope status object even when rebound to the same key', () => {
        const observer = vi.fn(); collector.subscribe(observer);
        const originalStatus = getPreviewReadStatus(mocks.bridge.engine!)!;
        storageRead = () => { detach?.(); detach = bindPreviewReadScope(mocks.bridge.engine!, { current: () => true, options: { authoredReadStorageKey: originalStatus.key, authoredReadTracking: true, untrackedReadScenes: ['preview'] } }); };
        expect(collector.refresh()).toBeUndefined(); expect(observer).not.toHaveBeenCalled();
    });
    it('captures callable descriptors without invoking progress accessors and detects replacement', () => {
        const getter = vi.fn(); Object.defineProperty(manager, 'getAllAuthored', { configurable: true, get: getter });
        expect(collector.refresh()?.authoredStatus).toBe('unavailable'); expect(getter).not.toHaveBeenCalled(); expect(getItem).not.toHaveBeenCalled();
        Reflect.deleteProperty(manager, 'getAllAuthored');
        storageRead = () => { Object.defineProperty(manager, 'getAllAuthored', { configurable: true, value: () => [] }); };
        expect(collector.refresh()).toBeUndefined();
    });
    it.each([1, 2])('rechecks source and Engine ownership after reflective progress callback %i', async trigger => {
        let calls = 0; const observer = vi.fn(), read = vi.fn(() => []); collector.subscribe(observer);
        const progress = new Proxy({ getAllAuthored: read }, { getOwnPropertyDescriptor(target, key) {
            if (key === 'getAllAuthored' && ++calls === trigger) { if (trigger === 1) mocks.project.treeRevision++; else Reflect.set(mocks.bridge.engine!, '_manifest', {}); }
            return Reflect.getOwnPropertyDescriptor(target, key);
        } });
        Reflect.set(mocks.bridge.engine!, 'readProgress', progress);
        const scope = (await createPreviewReadScope('/Game', mocks.project.manifest!, () => true))!; detach?.(); detach = bindPreviewReadScope(mocks.bridge.engine!, scope);
        expect(collector.refresh()).toBeUndefined(); expect(read).not.toHaveBeenCalled(); expect(observer).not.toHaveBeenCalled();
    });
    it('owns explicit legacy reads too and never publishes after their storage callback retires source', () => {
        const observer = vi.fn(); collector.subscribe(observer); storageRead = key => { if (key === 'legacy') mocks.project.treeRevision++; };
        expect(collector.refresh({ includeLegacy: true })).toBeUndefined(); expect(observer).not.toHaveBeenCalled();
    });
    it('keeps malformed group requirements invalid after detached request staging', () => {
        const snapshot = collector.refresh({ groups: [{ id: 'bad', label: 'Invalid', required: [{ lineId: 'shared', namespace: 'A', unit: { kind: 'scene', name: 'A' } } as never] }] });
        expect(snapshot?.report?.groups[0]).toMatchObject({ criterion: 'invalid', invalid: 1, marked: 0 });
    });
    it('can collect legacy observations only when explicitly requested, without canonical attribution', () => {
        manager.markRead('shared', 'A'); getItem.mockClear(); const snapshot = collector.refresh({ includeLegacy: true });
        expect(snapshot?.legacyStatus).toBe('available'); expect(snapshot?.report?.legacy.observations).toEqual([{ lineId: 'shared', namespace: 'A' }]); expect(snapshot?.report?.units[1].markedIds).toBe(0); expect(getItem.mock.calls.some(call => call[0] === 'legacy')).toBe(true);
    });
    it('never invokes observers after one retires ownership or dispose cancels a refresh', () => {
        const first = vi.fn(() => { mocks.project.treeRevision++; }), later = vi.fn(); collector.subscribe(first); collector.subscribe(later);
        expect(collector.refresh()).toBeUndefined(); expect(first).toHaveBeenCalledOnce(); expect(later).not.toHaveBeenCalled(); expect(collector.getSnapshot()).toBeUndefined();
        collector.dispose(); expect(collector.refresh()).toBeUndefined();
    });
    it('retires a reentrant manual refresh without recursively querying progress or publishing stale data', () => {
        const observer = vi.fn(); collector.subscribe(observer); storageRead = () => { collector.refresh(); };
        expect(collector.refresh()).toBeUndefined(); expect(getItem).toHaveBeenCalledOnce(); expect(observer).not.toHaveBeenCalled();
    });
    it.each([250, 2000, 8000])('collects %i known roots with bounded manual work and no source compiler calls', roots => {
        const commands = Array.from({ length: roots }, (_, index) => line(index === 0 ? 'shared' : 'L' + index));
        mocks.project.scenes = { A: commands }; Object.assign(mocks.project.sceneDocuments[key], { result: { scene: { commands }, success: true } });
        const start = performance.now();
        const snapshot = collector.refresh();
        const elapsed = performance.now() - start;
        expect(snapshot?.report?.units[0]).toMatchObject({ dialogueSites: roots, markedIds: 1, trackableIds: roots }); expect(mocks.parse).not.toHaveBeenCalled(); expect(mocks.flush).not.toHaveBeenCalled();
        console.info('READ_ANALYTICS_SCALE', { elapsedMs: Math.round(elapsed), roots });
    });
    it('checks stored source descriptors without rebuilding the model, querying storage or compiling source', () => {
        const ownKeys = vi.fn((value: object) => Reflect.ownKeys(value)), command = new Proxy<Script[number]>(line(), { ownKeys });
        mocks.project.scenes = { A: [command] }; Object.assign(mocks.project.sceneDocuments[key], { result: { scene: { commands: [command] }, success: true } }); expect(collector.refresh()?.report).toBeDefined(); ownKeys.mockClear(); getItem.mockClear();
        for (let index = 0; index < 100; index++) collector.getSnapshot(); expect(ownKeys).toHaveBeenCalled(); expect(getItem).not.toHaveBeenCalled(); expect(mocks.parse).not.toHaveBeenCalled(); expect(mocks.flush).not.toHaveBeenCalled();
        mocks.project.treeRevision++; expect(collector.getSnapshot()).toBeUndefined();
    });
});
