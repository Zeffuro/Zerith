import type { EngineDeps, Script } from '@zeffuro/zerith-core';

import { Engine, EventBus, FlowManager, SceneManager, StateManager } from '@zeffuro/zerith-core';
import { afterEach, expect, it, vi } from 'vitest';

import { useProjectStore } from '../../store/storeBootstrap';
import { useEngineBridgeStore } from '../../store/useEngineBridgeStore';
import { useWorkbenchStore } from '../../store/useWorkbenchStore';
import { captureDebugProjectSources } from '../debugProjectSources';
import { compileSceneDocument, sceneDocumentKey } from '../sceneDocuments/reader';

vi.mock('@pixi/sound', () => ({ sound: {} }));

const disposals: (() => void)[] = [];
const line = (lineId = 'target'): Script[number] => ({ lineId, speaker: '', text: 'Fresh', type: 'dialogue' });
function capture(engine: Engine) { const snapshot = captureDebugProjectSources(engine); disposals.push(snapshot.dispose); return snapshot; }
function fixture() {
    const events = new EventBus(), logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn() };
    const commands = [line()];
    const scenes = new SceneManager({ assets: { preloadSceneAssets: async () => {} }, events, logger });
    scenes.loadOwnedContent({ A: commands, preview: [] });
    const flow = new FlowManager({ events, handlers: new Map(), logger: logger as never, scenes });
    const engine = new Engine({}, { animations: {}, assets: {}, audio: {}, display: {}, events, flow, history: {}, input: {}, items: {}, notifications: {}, overlay: {}, saves: {}, scenes, spritesheets: {}, startScreen: {}, state: new StateManager(events) } as unknown as EngineDeps);
    useProjectStore.getState().setProject('/Game', []);
    useProjectStore.setState({ macros: {}, manifest: { scenes: { A: 'A.json' } }, sceneDocuments: {}, scenePaths: { A: '/Game/A.json' }, scenes: { A: commands } });
    useWorkbenchStore.setState({ activeTabId: 'A', tabs: [{ id: 'A', kind: 'script', path: '/Game/A.json', title: 'A' }] });
    useEngineBridgeStore.getState().setEngine(engine);
    return { commands, engine, flow, scenes };
}
afterEach(() => { for (const dispose of disposals.splice(0)) dispose(); });

it('inspects genuine project targets without admitting, stopping or borrowing an unbacked cold preview', () => {
    const h = fixture(), catalog = h.scenes.getOwnedContent(); const stop = vi.spyOn(h.flow, 'stop');
    const source = capture(h.engine);
    expect(source.issues).toEqual([]); expect(source.status).toBe('ready'); expect(source.names).toEqual(['A']);
    expect(source.index?.status === 'ready' && source.index.targets[0].selector.value).toBe('target');
    expect(Object.keys(source.scenes!)).toEqual(['A']); expect(h.scenes.getOwnedContent()).toBe(catalog); expect(stop).not.toHaveBeenCalled();
});

it('prepares exact settled Writer commands instead of an older project projection', () => {
    const h = fixture(), path = '/Game/A.zerith';
    const text = 'scene A\ncommand {"type":"dialogue","lineId":"writer","speaker":"","text":"Fresh"}\n';
    const record = compileSceneDocument(path, text);
    if (!record.result.success) throw new Error('Invalid Writer fixture.');
    useProjectStore.setState({ manifest: { scenes: { A: 'A.zerith' } }, sceneDocuments: { [sceneDocumentKey(path)]: record }, scenePaths: { A: path }, scenes: { A: [line('older')] } });
    useWorkbenchStore.setState({ tabs: [{ id: 'A', kind: 'script', path, savedTextContent: text, textContent: text, title: 'A' }] });
    const source = capture(h.engine); expect(source.status).toBe('ready'); expect(source.scenes!.A).toBe(record.result.scene.commands);
    expect(source.index?.status === 'ready' && source.index.targets[0].selector.value).toBe('writer');
});

it('latches source publication ABA and refuses to admit a repaired old snapshot', () => {
    const h = fixture(), previous = useProjectStore.getState().scenes, source = capture(h.engine);
    useProjectStore.setState({ scenes: { A: [line('new')] } }); useProjectStore.setState({ scenes: previous });
    expect(source.current()).toBe(false); expect(source.verify()).toBe(false);
});

it('defers silent opaque mutation detection to explicit verification without corpus work in current', () => {
    const h = fixture(), ownKeys = vi.fn((target: { opaque: { value: number } } & Script[number]) => Reflect.ownKeys(target));
    const command = new Proxy({ ...line(), opaque: { value: 1 } }, { ownKeys });
    useProjectStore.setState({ scenes: { A: [command] } });
    const source = capture(h.engine); expect(source.status).toBe('ready'); ownKeys.mockClear();
    for (let index = 0; index < 100; index++) expect(source.current()).toBe(true);
    expect(ownKeys).not.toHaveBeenCalled(); command.opaque.value = 2;
    expect(source.verify()).toBe(false); command.opaque.value = 1; expect(source.current()).toBe(false);
});

it('refuses an inactive raw JSON draft without parsing or changing runtime content', () => {
    const h = fixture(), catalog = h.scenes.getOwnedContent();
    useProjectStore.setState({ macros: { M: [line()] }, manifest: { macros: 'M.json', scenes: { A: 'A.json' } } });
    useWorkbenchStore.setState(state => ({ tabs: [...state.tabs, { dirty: true, id: 'M', jsonEditorDraft: { basis: 'file', session: {}, text: '{broken' }, kind: 'macros', path: '/Game/M.json', title: 'M' }] }));
    expect(capture(h.engine).status).toBe('unavailable'); expect(h.scenes.getOwnedContent()).toBe(catalog);
});

it('preserves own special scene names without changing map prototypes', () => {
    const h = fixture(); const scenes: Record<string, Script> = {};
    Object.defineProperty(scenes, '__proto__', { enumerable: true, value: [line()] });
    useProjectStore.setState({ manifest: { scenes: JSON.parse('{"__proto__":"safe.json"}') as Record<string, string> }, scenePaths: JSON.parse('{"__proto__":"/Game/safe.json"}') as Record<string, string>, scenes });
    const source = capture(h.engine); expect(source.status).toBe('ready'); expect(source.names).toEqual(['__proto__']);
    expect(Object.getPrototypeOf(source.scenes!)).toBe(Object.prototype); expect(Object.hasOwn(source.scenes!, '__proto__')).toBe(true);
});
