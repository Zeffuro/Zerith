import type { EngineDeps, ExecutionContext, Script } from '@zeffuro/zerith-core';

import { CallHandler, Engine, EventBus, EvidenceManager, FlowManager, ForHandler, HistoryManager, JumpHandler, SceneManager, SetHandler, StateManager } from '@zeffuro/zerith-core';
import { afterEach, expect, it, vi } from 'vitest';

import { startPreviewPlayback } from '../../hooks/usePlaybackControl';
import { useProjectStore } from '../../store/storeBootstrap';
import { useEngineBridgeStore } from '../../store/useEngineBridgeStore';
import { useWorkbenchStore } from '../../store/useWorkbenchStore';
import { startPlaytest } from '../playtests/playtestRuntime';
import { compileSceneDocument, sceneDocumentKey } from '../sceneDocuments/reader';
import { createSourceDebugController } from '../sourceDebugController';

vi.mock('@pixi/sound', () => ({ sound: {} }));

const disposals: (() => void)[] = [];
const line = (lineId: string): Script[number] => ({ lineId, speaker: '', text: lineId, type: 'dialogue' });
function fixture(input: { limits?: { commands: number; milliseconds: number }; macros?: Record<string, Script>; scenes?: Record<string, Script>; writer?: boolean } = {}) {
    let authored = input.scenes ?? { A: [{ key: 'score', type: 'set', value: 3 }, line('target'), { key: 'score', op: 'add', type: 'set', value: 7 }] };
    const writer = input.writer ? compileSceneDocument('/Game/A.zerith', `scene A\n${authored.A.map(command => `command ${JSON.stringify(command)}`).join('\n')}\n`) : undefined;
    if (writer && !writer.result.success) throw new Error('Invalid Writer fixture.');
    if (writer?.result.success) authored = { ...authored, A: writer.result.scene.commands };
    const macros = input.macros ?? {};
    const events = new EventBus(), logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn() }, preload = vi.fn(async () => {});
    const scenes = new SceneManager({ assets: { preloadSceneAssets: preload }, events, logger });
    scenes.loadOwnedContent({ preview: [] });
    const flow = new FlowManager({ events, handlers: new Map(), logger: logger as never, scenes });
    const seen: ExecutionContext[] = [], state = new StateManager(events);
    flow.registerHandlers([new SetHandler(state), new ForHandler(flow), new CallHandler(logger as never, scenes, flow), new JumpHandler(scenes),
        { autoNext: true, execute: (_command, context) => { seen.push(context!); }, type: 'dialogue' }]);
    const clearAudio = vi.fn();
    const engine = new Engine({}, { animations: { clear: vi.fn() }, assets: {}, audio: { pauseVoiceLines, stopAll: clearAudio }, display: { clearLayers: vi.fn() },
        events, flow, history: new HistoryManager(), input: {}, items: new EvidenceManager(), notifications: {}, overlay: {}, saves: {}, scenes,
        spritesheets: {}, startScreen: {}, state } as unknown as EngineDeps);
    useProjectStore.getState().setProject('/Game', []);
    const paths = Object.fromEntries(Object.keys(authored).map(name => [name, writer && name === 'A' ? writer.path : `/Game/${name}.json`]));
    useProjectStore.setState({ macros, manifest: { macros, scenes: Object.fromEntries(Object.keys(authored).map(name => [name, writer && name === 'A' ? 'A.zerith' : `${name}.json`])) }, sceneDocuments: writer ? { [sceneDocumentKey(writer.path)]: writer } : {}, scenePaths: paths, scenes: authored });
    useWorkbenchStore.setState({ activeTabId: 'A', tabs: Object.keys(authored).map(name => ({ id: name, kind: 'script' as const, path: paths[name], savedTextContent: writer && name === 'A' ? writer.text : undefined, textContent: writer && name === 'A' ? writer.text : undefined, title: name })) });
    useEngineBridgeStore.getState().setEngine(engine);
    const controller = createSourceDebugController(engine, input.limits);
    disposals.push(() => { controller.dispose(); flow.destroy(); });
    expect(controller.inspect()).toBe(true);
    const target = (value = 'target') => {
        const selected = controller.getSnapshot().targets.find(target => target.selector.value === value);
        if (!selected) throw new Error(`Missing fixture target ${value}: ${controller.getSnapshot().status}`);
        return selected.key;
    };
    return { authored, clearAudio, controller, engine, events, flow, logger, preload, scenes, seen, state, target, writer };
}
function pauseVoiceLines() { return releaseVoice; }
function releaseVoice() {}
async function settle() { for (let index = 0; index < 200; index++) await Promise.resolve(); }

afterEach(() => {
    for (const dispose of disposals.splice(0)) dispose();
    useEngineBridgeStore.getState().setEngine(undefined); vi.useRealTimers(); vi.restoreAllMocks();
});

it('an older toolbar preload cannot restart over a newer debugger-held native run', async () => {
    const h = fixture(); let complete: (() => void) | undefined;
    h.preload.mockImplementationOnce(() => new Promise<void>(resolve => { complete = resolve; }));
    const oldToolbar = startPreviewPlayback(h.engine, h.authored.A, 0, 1, () => 1, true);
    await settle();
    expect(await h.controller.runScene('A', h.target())).toBe(true); await settle();
    expect(h.controller.pull().phase).toBe('held'); expect(h.seen).toHaveLength(0);
    complete!(); await oldToolbar; await settle();
    const phase = h.controller.pull().phase; await settle();
    expect({ phase, score: h.state.get('score'), seen: h.seen.length }).toEqual({ phase: 'held', score: 3, seen: 0 });
});

it('an older playtest preload cannot restart over a newer debugger-held native run', async () => {
    const h = fixture(); let complete: (() => void) | undefined;
    h.preload.mockImplementationOnce(() => new Promise<void>(resolve => { complete = resolve; }));
    const oldPlaytest = startPlaytest(h.engine, { choices: [], expectedState: {}, id: 'probe', index: 0, inventory: [], name: 'Probe', scene: 'A', state: {} }, h.authored, () => true);
    await settle(); expect(await h.controller.runScene('A', h.target())).toBe(true); await settle();
    expect(h.controller.pull().phase).toBe('held');
    complete!(); await oldPlaytest; await settle();
    const phase = h.controller.pull().phase; await settle();
    expect({ phase, score: h.state.get('score'), seen: h.seen.length }).toEqual({ phase: 'held', score: 3, seen: 0 });
});

