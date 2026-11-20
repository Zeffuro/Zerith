import type { EngineDeps, Script } from '@zeffuro/zerith-core';

import { Engine } from '@zeffuro/zerith-core';
import { afterEach, expect, it, vi } from 'vitest';

vi.mock('@zeffuro/zerith-core', async () => {
    const { Engine } = await import('../../../../core/src/Engine');
    const { FlowManager } = await import('../../../../core/src/managers/FlowManager');
    const { SceneManager } = await import('../../../../core/src/managers/SceneManager');
    const { registerEngineDisposal } = await import('../../../../core/src/runtime/engineDisposal');
    return { deepClone: structuredClone, Engine, FlowManager, registerEngineDisposal, SceneManager, WEATHER_PRESET_DEFAULTS: {} };
});
vi.mock('@zeffuro/zerith-core/schemas', () => import('../../../../core/src/schemas'));
vi.mock('@zeffuro/zerith-core/source', () => import('../../../../core/src/source'));

import { SchemaRegistry } from '@zeffuro/zerith-core/schemas';

import { EventBus } from '../../../../core/src/managers/EventBus';
import { FlowManager } from '../../../../core/src/managers/FlowManager';
import { SceneManager } from '../../../../core/src/managers/SceneManager';
import { StateManager } from '../../../../core/src/managers/StateManager';
import { disposeEngineResources } from '../../../../core/src/runtime/engineDisposal';
import { holdNativeExecutionEntry } from '../../../../core/src/runtime/executionEntryHold';
import { useProjectStore } from '../../store/storeBootstrap';
import { useEngineBridgeStore } from '../../store/useEngineBridgeStore';
import { useWorkbenchStore } from '../../store/useWorkbenchStore';
import { captureDebugSourceBindings } from '../debugSourceBindings';
import * as narrativeModel from '../narrativeDebugModel';
import { compileSceneDocument } from '../sceneDocuments/reader';

const disposals: (() => void)[] = [];
const line = (lineId = 'line'): Script[number] => ({ lineId, speaker: '', text: 'Source', type: 'dialogue' });
async function fixture(writer = false, supplied?: Script) {
    const path = writer ? '/Game/A.zerith' : '/Game/A.json';
    const record = writer ? compileSceneDocument(path, 'scene A\ncommand {"type":"dialogue","lineId":"line","speaker":"","text":"Source"}\n') : undefined;
    if (record && !record.result.success) throw new Error(JSON.stringify(record.result.diagnostics));
    const commands = record?.result.success ? record.result.scene.commands : supplied ?? [line()];
    const events = new EventBus(), logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn() };
    const scenes = new SceneManager({ assets: { preloadSceneAssets: async () => {} }, events, logger });
    scenes.loadOwnedContent({ A: commands }, { M: [line('macro')] }); await scenes.jumpToScene('A');
    const flow = new FlowManager({ events, handlers: new Map(), logger: logger as never, scenes });
    const engine = new Engine({}, { animations: {}, assets: {}, audio: {}, display: {}, events, flow, history: {}, input: {}, items: {}, notifications: {}, overlay: {}, saves: {}, scenes, spritesheets: {}, startScreen: {}, state: new StateManager(events) } as unknown as EngineDeps);
    useProjectStore.getState().setProject('/Game', []);
    useProjectStore.setState({ macros: { M: [line('macro')] }, manifest: { macros: { M: [line('macro')] }, scenes: { A: writer ? 'A.zerith' : 'A.json' } }, sceneDocuments: record ? { [path]: record } : {}, scenePaths: { A: path }, scenes: { A: commands } });
    useWorkbenchStore.setState({ activeTabId: 'A', tabs: [{ id: 'A', kind: 'script', path, savedTextContent: record?.text, textContent: record?.text, title: 'A' }] });
    useEngineBridgeStore.getState().setEngine(engine);
    return { commands, engine, events, flow, path, record, scenes };
}
afterEach(() => { for (const dispose of disposals.splice(0)) dispose(); vi.restoreAllMocks(); });
function capture(engine: Engine, owns?: () => boolean) { const result = captureDebugSourceBindings(engine, owns); disposals.push(result.dispose); return result; }

it.each([false, true])('binds actual native default scene and stored Writer commands: %s', async writer => {
    const h = await fixture(writer); const result = capture(h.engine);
    expect(result.issues).toEqual([]); expect(result.status).toBe('ready');
    expect(result.bindings.map(binding => [binding.target.unit.kind, binding.target.unit.name, binding.target.selector.value])).toEqual([['scene', 'A', 'line'], ['macro', 'M', 'macro']]);
    expect(result.bindings[0].backing.file).toBe(h.path); expect(result.bindings.every(binding => binding.current())).toBe(true);
});

it('keeps a macro source lease through native navigation to execution B and unrelated active-file selection', async () => {
    const h = await fixture(); const b = [line('B')]; h.scenes.addScene('B', b);
    const project = useProjectStore.getState(); useProjectStore.setState({ manifest: { ...project.manifest, scenes: { ...project.manifest?.scenes, B: 'B.json' } }, scenePaths: { ...project.scenePaths, B: '/Game/B.json' }, scenes: { ...project.scenes, B: b } });
    const result = capture(h.engine); expect(result.status).toBe('ready');
    const macro = result.bindings.find(binding => binding.target.unit.kind === 'macro')!;
    await h.scenes.jumpToScene('B'); useProjectStore.setState({ activeFile: '/Game/unrelated.json' });
    expect(macro.target.unit).toEqual({ kind: 'macro', name: 'M' }); expect(macro.current()).toBe(true);
});
it('binds temporary preview only to its unique captured source file and keeps the native unit name', async () => {
    const h = await fixture(true); h.scenes.addScene('preview', h.commands); useEngineBridgeStore.getState().setPreviewSourceFile(h.engine, h.path);
    const result = capture(h.engine); expect(result.status).toBe('ready');
    const preview = result.bindings.find(binding => binding.target.unit.name === 'preview')!;
    expect(preview.target.unit).toEqual({ kind: 'scene', name: 'preview' }); expect(preview.backing.file).toBe(h.path); expect(preview.current()).toBe(true);
});
it.each(['alias', 'real-preview-collision', 'missing-path'])('refuses ambiguous temporary source mapping: %s', async mode => {
    const h = await fixture(); h.scenes.addScene('preview', h.commands); const project = useProjectStore.getState();
    if (mode === 'alias') useProjectStore.setState({ scenePaths: { A: h.path, Alias: h.path } });
    if (mode === 'real-preview-collision') useProjectStore.setState({ scenes: { ...project.scenes, preview: h.commands } });
    useEngineBridgeStore.getState().setPreviewSourceFile(h.engine, mode === 'missing-path' ? '/Game/unknown.json' : h.path);
    expect(capture(h.engine).status).toBe('unavailable');
});
it('supports a real authored scene named preview without a temporary source hint', async () => {
    const h = await fixture(); const commands = [line('authored-preview')]; h.scenes.addScene('preview', commands);
    const project = useProjectStore.getState(); useProjectStore.setState({ manifest: { ...project.manifest, scenes: { ...project.manifest?.scenes, preview: 'preview.json' } }, scenePaths: { ...project.scenePaths, preview: '/Game/preview.json' }, scenes: { ...project.scenes, preview: commands } });
    const result = capture(h.engine); expect(result.status).toBe('ready');
    expect(result.bindings.find(binding => binding.target.unit.name === 'preview')?.backing.file).toBe('/Game/preview.json');
});
it.each(['project', 'generation', 'manifest', 'engine', 'source', 'catalog', 'raw-json', 'schema', 'config', 'method'])('latches %s retirement and cannot resurrect after observed repair', async mode => {
    const h = await fixture(); const originalSchema = SchemaRegistry.get('dialogue')!; const result = capture(h.engine); expect(result.status).toBe('ready');
    const bridge = useEngineBridgeStore.getState(), project = useProjectStore.getState();
    try {
        if (mode === 'project') useProjectStore.setState({ projectPath: '/Other' });
        if (mode === 'generation') useProjectStore.setState({ projectGeneration: project.projectGeneration + 1 });
        if (mode === 'manifest') useProjectStore.setState({ manifest: { ...project.manifest } });
        if (mode === 'engine') useEngineBridgeStore.getState().setEngine(undefined);
        if (mode === 'source') { h.commands[0].lineId = 'changed'; useProjectStore.setState({ treeRevision: useProjectStore.getState().treeRevision + 1 }); }
        if (mode === 'catalog') h.scenes.getOwnedContent()!.replace({ kind: 'macro', name: 'M' }, [line('changed')]);
        if (mode === 'raw-json') useWorkbenchStore.setState(state => ({ tabs: state.tabs.map(tab => ({ ...tab, jsonEditorDraft: { basis: 'projection', session: {}, text: '{invalid' } })) }));
        if (mode === 'schema') SchemaRegistry.register('dialogue', originalSchema.refine(() => true));
        if (mode === 'config') Reflect.set(h.engine.config, 'text', { markupMode: 'plain' });
        if (mode === 'method') Object.defineProperty(h.scenes, 'readAuthoredUnit', { configurable: true, value: () => h.commands });
        expect(mode === 'config' ? result.verify() : result.bindings[0].current()).toBe(false);
        useProjectStore.setState(project); useEngineBridgeStore.setState(bridge); h.commands[0].lineId = 'line';
        Reflect.deleteProperty(h.scenes, 'readAuthoredUnit'); expect(result.bindings[0].current()).toBe(false);
    } finally { if (SchemaRegistry.get('dialogue') !== originalSchema) SchemaRegistry.register('dialogue', originalSchema); }
});
it.each(['pending', 'invalid', 'missing', 'schema'])('refuses inactive Writer source %s without changing runtime ownership', async status => {
    const h = await fixture(true); h.flow.registerHandler({ autoNext: false, execute() {}, type: 'dialogue' });
    let hold: ReturnType<typeof holdNativeExecutionEntry>; h.events.once('flow:execution', context => { hold = holdNativeExecutionEntry(h.flow, context); }); h.flow.start();
    for (let index = 0; index < 20; index++) await Promise.resolve(); expect(hold?.current()).toBe(true);
    useProjectStore.setState({ activeFile: undefined }); useWorkbenchStore.setState({ activeTabId: undefined });
    if (status === 'missing') useProjectStore.setState({ sceneDocuments: {} });
    else useProjectStore.setState({ sceneDocuments: { [h.path]: { ...h.record!, ...(status === 'schema' ? { schemaRevision: -1 } : { result: status === 'invalid' ? { success: false } : undefined, status: status === 'invalid' ? 'settled' : 'pending' }) } as never } });
    expect(capture(h.engine).status).toBe('unavailable'); expect(hold?.current()).toBe(true); hold!.release(); h.flow.destroy();
});
it('rebinds semantically equal Writer comment settlement without resetting the genuine native held entry', async () => {
    const h = await fixture(true); h.flow.registerHandler({ autoNext: false, execute() {}, type: 'dialogue' });
    const result = capture(h.engine); let hold: ReturnType<typeof holdNativeExecutionEntry>;
    h.events.once('flow:execution', context => { hold = holdNativeExecutionEntry(h.flow, context); }); h.flow.start();
    for (let index = 0; index < 20; index++) await Promise.resolve(); expect(hold?.current()).toBe(true);
    const next = compileSceneDocument(h.path, h.record!.text + '\n', 2, 2); expect(next.result.success).toBe(true);
    useWorkbenchStore.setState(state => ({ tabs: state.tabs.map(tab => ({ ...tab, textContent: next.text })) })); useProjectStore.setState({ sceneDocuments: { [h.path]: next } });
    expect(result.bindings[0].current()).toBe(false); const rebound = capture(h.engine); expect(rebound.status).toBe('ready');
    expect(rebound.bindings[0].target.key).toBe(result.bindings[0].target.key); expect(rebound.bindings[0].current()).toBe(true); expect(hold?.current()).toBe(true);
    hold!.release(); h.flow.destroy();
});
it('never executes own method getters or unknown opaque source metadata when it cannot prove exact equality', async () => {
    const h = await fixture(); const getter = vi.fn(); Object.defineProperty(h.scenes, 'getOwnedContent', { configurable: true, get: getter });
    expect(capture(h.engine).status).toBe('unavailable'); expect(getter).not.toHaveBeenCalled(); Reflect.deleteProperty(h.scenes, 'getOwnedContent');
    Reflect.set(h.commands[0], 'opaque', { commands: [line('fake')] }); expect(capture(h.engine).status).toBe('unavailable');
});
it('latches in-place source ABA observed by a synchronous source-store notification inside owns', async () => {
    const h = await fixture(); let armed = false;
    const result = capture(h.engine, () => { if (armed) { armed = false; h.commands[0].lineId = 'changed'; useProjectStore.setState({ treeRevision: useProjectStore.getState().treeRevision + 1 }); h.commands[0].lineId = 'line'; } return true; });
    expect(result.status).toBe('ready'); armed = true; expect(result.bindings[0].current()).toBe(false); expect(result.bindings[0].current()).toBe(false);
    expect(capture(h.engine).status).toBe('ready');
});
it('detects a source change during initial owns before publishing any bindings', async () => {
    const h = await fixture(); const result = capture(h.engine, () => { h.commands[0].lineId = 'changed'; useProjectStore.setState({ treeRevision: useProjectStore.getState().treeRevision + 1 }); h.commands[0].lineId = 'line'; return true; });
    expect(result.status).toBe('unavailable'); expect(result.bindings).toHaveLength(0);
});
it('retirement caused by reentrant dispose cannot be overwritten by the outer owner callback', async () => {
    const h = await fixture(); let armed = false; const result = capture(h.engine, () => { if (armed) result.dispose(); return true; });
    armed = true; expect(result.bindings[0].current()).toBe(false);
});
it('observes close/reopen ABA even when restored tab id/path/content are identical', async () => {
    const h = await fixture(); const result = capture(h.engine); const state = useWorkbenchStore.getState();
    useWorkbenchStore.setState({ tabs: [] }); useWorkbenchStore.setState({ tabs: state.tabs }); expect(result.bindings[0].current()).toBe(false);
});
it('keeps live state/player preferences and opaque storage provider internals outside the source lease', async () => {
    const h = await fixture(); class Storage { mutable = 1; getItem() {} }
    const storage = new Storage(); h.engine.config.storage = storage as never;
    const result = capture(h.engine); expect(result.status).toBe('ready'); storage.mutable++;
    h.engine.stateManager.set('live-progress', 2); h.engine.theme = { ...h.engine.theme, fontSize: 32 };
    expect(result.bindings[0].current()).toBe(true);
});
it('current source proof never invokes compiler/schema callbacks and produces a frozen detached target/backing DTO', async () => {
    const h = await fixture(true); const result = capture(h.engine); const validate = vi.spyOn(SchemaRegistry, 'getCommandSchema');
    for (let index = 0; index < 10; index++) expect(result.bindings[0].current()).toBe(true);
    expect(validate).not.toHaveBeenCalled(); expect(Object.isFrozen(result.bindings)).toBe(true); expect(Object.isFrozen(result.bindings[0].backing.prefix)).toBe(true);
    result.dispose(); expect(result.bindings[0].current()).toBe(false);
});

it('detects a silent nested command mutation only at the explicit bounded verification boundary', async () => {
    const h = await fixture(); const result = capture(h.engine); expect(result.status).toBe('ready');
    h.commands[0].lineId = 'unpublished'; expect(result.bindings[0].current()).toBe(true); expect(result.verify()).toBe(false);
    h.commands[0].lineId = 'line'; expect(result.bindings[0].current()).toBe(false);
});
it('does no source corpus descriptor traversal during fast current checks', async () => {
    const h = await fixture(); const ownKeys = vi.fn((target: object) => Reflect.ownKeys(target));
    const command = new Proxy<Script[number]>(h.commands[0], { ownKeys }); useProjectStore.setState({ scenes: { A: [command] } });
    const result = capture(h.engine); expect(result.status).toBe('ready'); ownKeys.mockClear();
    for (let index = 0; index < 100; index++) expect(result.bindings[0].current()).toBe(true);
    expect(ownKeys).not.toHaveBeenCalled(); expect(result.verify()).toBe(true); expect(ownKeys).toHaveBeenCalled();
});

it.each([250, 2000, 8000])('captures %i real native source lines once and keeps fast current checks independent of source length', async lines => {
    const h = await fixture(false, Array.from({ length: lines }, (_, index) => line(`L${index}`)));
    const start = performance.now(); const result = capture(h.engine); const captured = performance.now() - start;
    expect(result.status).toBe('ready'); expect(result.index?.status === 'ready' && result.index.counts.dialogue).toBe(lines + 1);
    const now = performance.now(); for (let index = 0; index < 100; index++) expect(result.bindings[0].current()).toBe(true);
    console.info('DEBUG_SOURCE_BINDING_SCALE', { captureMs: Math.round(captured), fast100Ms: Math.round(performance.now() - now), lines });
});

it('retires immediately on the native Engine resource disposal boundary', async () => {
    const h = await fixture(); const result = capture(h.engine); expect(result.status).toBe('ready');
    disposeEngineResources(h.engine); expect(result.bindings[0].current()).toBe(false); expect(result.verify()).toBe(false);
});
it('refuses legacy mutable native scene content even when its current commands match', async () => {
    const h = await fixture(); h.scenes.loadScenes({ A: h.commands });
    expect(capture(h.engine).issues).toEqual(['Immutable authored content is unavailable for this preview.']);
});
it('does not query read progress or storage during manual capture or current/verify', async () => {
    const h = await fixture(); const get = vi.fn(); const progress = Object.defineProperty({}, 'getAllAuthored', { get }); Reflect.set(h.engine, 'readProgress', progress);
    const result = capture(h.engine); expect(result.status).toBe('ready'); expect(result.bindings[0].current()).toBe(true); expect(result.verify()).toBe(true); expect(get).not.toHaveBeenCalled();
});

it('refuses a new project unit absent from the current immutable runtime instead of hiding it', async () => {
    const h = await fixture(); const project = useProjectStore.getState();
    useProjectStore.setState({ manifest: { ...project.manifest, scenes: { ...project.manifest?.scenes, B: 'B.json' } }, scenePaths: { ...project.scenePaths, B: '/Game/B.json' }, scenes: { ...project.scenes, B: [line('new')] } });
    expect(capture(h.engine).issues).toEqual(['Some project units are missing from the immutable runtime catalog.']);
});
it('supports the last exact unit at the 10,000-unit boundary and refuses native overflow before matching', async () => {
    const h = await fixture(); const scenes: Record<string, Script> = { A: h.commands };
    const paths: Record<string, string> = { A: h.path }; const manifest: Record<string, string> = { A: 'A.json' };
    for (let index = 0; index < 9998; index++) { const name = `U${index}`; scenes[name] = []; paths[name] = `/Game/${name}.json`; manifest[name] = `${name}.json`; }
    scenes.U9997 = [line('last-unit')];
    h.scenes.loadOwnedContent(scenes, { M: [line('macro')] });
    useProjectStore.setState({ manifest: { macros: { M: [line('macro')] }, scenes: manifest }, scenePaths: paths, scenes });
    const result = capture(h.engine); expect(result.status).toBe('ready');
    expect(result.index?.status === 'ready' && result.index.counts.units).toBe(10_000); expect(result.bindings.some(binding => binding.target.selector.value === 'last-unit')).toBe(true);
    h.scenes.addScene('Overflow', []); const signature = vi.spyOn(narrativeModel, 'narrativeDataSignature');
    expect(capture(h.engine).issues).toEqual(['Native source exceeds 10,000 units.']); expect(signature).not.toHaveBeenCalled();
});

it('does not invoke an exception message accessor while retiring a failed capture', async () => {
    const h = await fixture(); const get = vi.fn(); const error = new Error('private'); Object.defineProperty(error, 'message', { get });
    expect(capture(h.engine, () => { throw error; }).status).toBe('unavailable'); expect(get).not.toHaveBeenCalled();
});
