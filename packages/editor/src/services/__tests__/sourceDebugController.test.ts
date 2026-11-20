import type { EngineDeps, ExecutionContext, Script } from '@zeffuro/zerith-core';

import { CallHandler, Engine, EventBus, EvidenceManager, FlowManager, ForHandler, HistoryManager, isNativeExecutionRunCurrent, JumpHandler, SceneManager, SetHandler, startNativeExecutionRun, StateManager } from '@zeffuro/zerith-core';
import { SchemaRegistry } from '@zeffuro/zerith-core/schemas';
import { afterEach, expect, it, vi } from 'vitest';

import { useProjectStore } from '../../store/storeBootstrap';
import { useEngineBridgeStore } from '../../store/useEngineBridgeStore';
import { useWorkbenchStore } from '../../store/useWorkbenchStore';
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

it('runs a real scene prefix and holds before the selected handler, then explicitly continues', async () => {
    const h = fixture();
    expect(await h.controller.runScene('A', h.target())).toBe(true); await settle();
    expect(h.controller.pull().phase).toBe('held'); expect(h.state.get('score')).toBe(3); expect(h.seen).toHaveLength(0);
    expect(h.controller.continue()).toBe(true); await settle();
    expect(h.seen).toHaveLength(1); expect(h.state.get('score')).toBe(10); expect(h.controller.getSnapshot().active).toBe(false);
});

it('keeps a persistent real B breakpoint across two loop encounters after A and macro Jump B', async () => {
    const h = fixture({ macros: { M: [line('inner'), { to: 'B', type: 'jump' }, { key: 'macroTail', type: 'set', value: true }] }, scenes: {
        A: [{ key: 'score', type: 'set', value: 3 }, { name: 'M', type: 'call' }],
        B: [{ body: [line('shared')], from: 0, iterator: 'i', to: 1, type: 'for' }, { key: 'score', op: 'add', type: 'set', value: 7 }],
    } });
    expect(await h.controller.runScene('A', h.target('shared'), false)).toBe(true); await settle();
    const first = h.controller.pull(); expect(first.phase).toBe('held'); expect(h.state.get('score')).toBe(3); expect(h.state.get('macroTail')).toBe(true);
    expect(h.seen.map(context => context.provenance.origin.kind === 'authored' ? context.provenance.origin.address.unit.name : '')).toEqual(['M']);
    expect(first.selected?.execution?.provenance.iterations.at(-1)?.value).toBe(0);
    expect(h.controller.continue()).toBe(true); await settle(); const second = h.controller.pull();
    expect(second.phase).toBe('held'); expect(second.selected?.execution?.provenance.iterations.at(-1)?.value).toBe(1);
    expect(second.selected?.execution?.occurrence).toBeGreaterThan(first.selected!.execution!.occurrence);
    expect(h.seen).toHaveLength(2); expect(h.state.get('score')).toBe(3);
    expect(h.controller.continue()).toBe(true); await settle(); expect(h.seen).toHaveLength(3); expect(h.state.get('score')).toBe(10);
});

it('refuses changed authored source while retaining the genuine held entry until cancel', async () => {
    const h = fixture(); expect(await h.controller.runScene('A', h.target())).toBe(true); await settle();
    const current = h.authored.A; useProjectStore.setState({ scenes: { A: current.map(command => command.type === 'dialogue' ? { ...command, text: 'Changed source' } : command) } });
    expect(h.controller.pull().phase).toBe('source-stale'); expect(h.controller.continue()).toBe(false); await settle();
    expect(h.seen).toHaveLength(0); expect(h.state.get('score')).toBe(3);
    h.controller.cancel(); await settle(); expect(h.flow.isStarted).toBe(false); expect(h.seen).toHaveLength(0);
});

it('cancel while held stops only its pending prefix and never runs the selected handler', async () => {
    const h = fixture(); expect(await h.controller.runScene('A', h.target())).toBe(true); await settle();
    h.controller.cancel(); await settle(); expect(h.seen).toHaveLength(0); expect(h.state.get('score')).toBe(3);
    expect(h.flow.isStarted).toBe(false); expect(h.controller.getSnapshot().outcome).toBe('cancelled');
});

it('older cancellation cannot stop a newer same-Flow native start', async () => {
    const h = fixture(); expect(await h.controller.runScene('A', h.target())).toBe(true); await settle();
    const newer = startNativeExecutionRun(h.flow)!; h.controller.cancel(); await settle();
    expect(isNativeExecutionRunCurrent(newer, h.flow)).toBe(true); expect(h.flow.isStarted).toBe(true);
    expect(h.seen).toHaveLength(1); expect(h.state.get('score')).toBe(10);
});

it('times out a pre-entry run behind a foreign suspension and preserves that foreign token', async () => {
    vi.useFakeTimers(); const h = fixture({ limits: { commands: 100, milliseconds: 25 } }), release = h.flow.acquireSuspension();
    try {
        expect(await h.controller.runScene('A', h.target())).toBe(true); await settle(); expect(h.state.get('score')).toBeUndefined();
        await vi.advanceTimersByTimeAsync(30); await settle(); expect(h.controller.getSnapshot().outcome).toBe('unreached'); expect(h.flow.isStarted).toBe(false);
        const newer = startNativeExecutionRun(h.flow)!; await settle(); expect(h.state.get('score')).toBeUndefined();
        release(); await settle(); expect(h.state.get('score')).toBe(10); expect(isNativeExecutionRunCurrent(newer, h.flow)).toBe(true);
    } finally { release(); }
});

it('cancel during genuine scene preload prevents late native admission or playback', async () => {
    const h = fixture(); let complete: (() => void) | undefined;
    h.preload.mockImplementationOnce(() => new Promise<void>(resolve => { complete = resolve; }));
    const pending = h.controller.runScene('A', h.target()); await settle();
    expect(h.controller.getSnapshot().phase).toBe('loading'); h.controller.cancel(); expect(await pending).toBe(false);
    complete!(); await settle(); expect(h.scenes.currentSceneName).not.toBe('A'); expect(h.seen).toHaveLength(0); expect(h.flow.isStarted).toBe(false);
});

it('times out an actual running prefix after entry consumption without executing its later target', async () => {
    vi.useFakeTimers();
    const h = fixture({ limits: { commands: 100, milliseconds: 25 }, scenes: { A: [line('gate'), line('target'), { key: 'tail', type: 'set', value: true }] } });
    let complete: (() => void) | undefined;
    h.flow.registerHandler({ autoNext: true, execute: (_command, context) => {
        h.seen.push(context!); return new Promise<void>(resolve => { complete = resolve; });
    }, type: 'dialogue' });
    try {
        expect(await h.controller.runScene('A', h.target())).toBe(true); await settle(); expect(h.seen).toHaveLength(1); expect(h.flow.isBusy).toBe(true);
        await vi.advanceTimersByTimeAsync(30); await settle(); expect(h.controller.getSnapshot().outcome).toBe('unreached'); expect(h.flow.isStarted).toBe(false);
        complete!(); await settle(); expect(h.seen).toHaveLength(1); expect(h.state.get('tail')).toBeUndefined();
    } finally { complete?.(); }
});

it('rebinds settled Writer comment-only changes before explicitly continuing the same genuine hold', async () => {
    const h = fixture({ writer: true }); expect(await h.controller.runScene('A', h.target())).toBe(true); await settle();
    const first = h.controller.pull().selected!.execution!, text = h.writer!.text + '# explanation only\n';
    const record = compileSceneDocument(h.writer!.path, text, 2, 2); expect(record.result.success).toBe(true);
    useWorkbenchStore.setState(state => ({ tabs: state.tabs.map(tab => ({ ...tab, textContent: text })) }));
    useProjectStore.setState({ sceneDocuments: { [sceneDocumentKey(record.path)]: record } });
    expect(h.controller.pull().phase).toBe('source-stale'); expect(h.controller.continue()).toBe(true); await settle();
    expect(h.seen).toHaveLength(1); expect(h.seen[0]).toBe(first); expect(h.state.get('score')).toBe(10);
});

it('revalidates a changed schema refinement closure without requiring a schema revision change', async () => {
    const schema = SchemaRegistry.get('dialogue')!; let allowed = true;
    SchemaRegistry.register('dialogue', schema.refine(() => allowed));
    try {
        const h = fixture(); expect(await h.controller.runScene('A', h.target())).toBe(true); await settle();
        const revision = SchemaRegistry.revision; allowed = false;
        expect(h.controller.continue()).toBe(false); await settle(); expect(SchemaRegistry.revision).toBe(revision); expect(h.seen).toHaveLength(0);
        allowed = true; expect(h.controller.continue()).toBe(true); await settle(); expect(h.seen).toHaveLength(1); expect(h.state.get('score')).toBe(10);
    } finally { SchemaRegistry.register('dialogue', schema); }
});

it('enforces a command budget before the over-budget native handler executes', async () => {
    const h = fixture({ limits: { commands: 1, milliseconds: 60_000 }, scenes: { A: [{ key: 'score', type: 'set', value: 3 }, { key: 'score', type: 'set', value: 100 }, line('target')] } });
    expect(await h.controller.runScene('A', h.target())).toBe(true); await settle();
    expect(h.controller.getSnapshot().outcome).toBe('unreached'); expect(h.state.get('score')).toBe(3); expect(h.seen).toHaveLength(0); expect(h.flow.isStarted).toBe(false);
});

it.each([{ commands: 0, milliseconds: 1 }, { commands: 1, milliseconds: 0 }, { commands: 1.5, milliseconds: 1 },
    { commands: 200_001, milliseconds: 1 }, { commands: 1, milliseconds: 600_001 }, { commands: 1, milliseconds: Number.NaN }])('refuses invalid debugger limits %j', limits => {
    const h = fixture(); expect(() => createSourceDebugController(h.engine, limits)).toThrow('Invalid debugger limits.');
});

it('arms a genuine existing native run and explicitly resumes a manual pause before the target', async () => {
    const h = fixture(); h.scenes.loadOwnedContent(h.authored); await h.scenes.jumpToScene('A');
    const release = h.flow.acquireSuspension();
    try {
        startNativeExecutionRun(h.flow); expect(h.controller.armCurrent(h.target())).toBe(true);
        h.engine.pause(); release(); await settle(); expect(h.flow.isPaused).toBe(true); expect(h.state.get('score')).toBeUndefined();
        expect(h.controller.continue()).toBe(true); await settle(); expect(h.controller.pull().phase).toBe('held');
        expect(h.state.get('score')).toBe(3); expect(h.seen).toHaveLength(0);
    } finally { release(); }
});

it('refuses current-arm for an unbacked cold runtime without admitting project source', () => {
    const h = fixture(), catalog = h.scenes.getOwnedContent();
    expect(h.controller.armCurrent(h.target())).toBe(false); expect(h.scenes.getOwnedContent()).toBe(catalog); expect(h.flow.isStarted).toBe(false);
});

it('an older run-from clear cannot erase a directly started newer native run', async () => {
    const h = fixture(); let newer: ReturnType<typeof startNativeExecutionRun>;
    h.clearAudio.mockImplementationOnce(() => { newer = startNativeExecutionRun(h.flow); h.flow.pause(); h.state.set('newer', true); });
    expect(await h.controller.runScene('A', h.target())).toBe(false); await settle();
    expect(isNativeExecutionRunCurrent(newer!, h.flow)).toBe(true); expect(h.flow.isPaused).toBe(true); expect(h.state.get('newer')).toBe(true); expect(h.seen).toHaveLength(0);
});

it('an older run-from clear cannot publish over a synchronously started newer debugger request', async () => {
    const h = fixture(), target = h.target(); let newer: Promise<boolean> | undefined;
    h.clearAudio.mockImplementationOnce(() => { newer = h.controller.runScene('A', target); });
    const old = h.controller.runScene('A', target);
    expect(await old).toBe(false); expect(await newer).toBe(true); await settle();
    expect(h.controller.pull().phase).toBe('held'); expect(h.state.get('score')).toBe(3); expect(h.seen).toHaveLength(0);
});

it.each(['engine', 'project'] as const)('latches %s ABA ownership loss during native scene preload', async kind => {
    const h = fixture(); let complete: (() => void) | undefined;
    h.preload.mockImplementationOnce(() => new Promise<void>(resolve => { complete = resolve; }));
    const pending = h.controller.runScene('A', h.target()); await settle(); expect(h.controller.getSnapshot().phase).toBe('loading');
    if (kind === 'engine') { useEngineBridgeStore.getState().setEngine(undefined); useEngineBridgeStore.getState().setEngine(h.engine); }
    else { const path = useProjectStore.getState().projectPath; useProjectStore.setState({ projectPath: '/Other' }); useProjectStore.setState({ projectPath: path }); }
    expect(await pending).toBe(false); complete!(); await settle();
    expect(h.controller.pull().phase).toBe('retired'); expect(h.controller.getSnapshot().active).toBe(false); expect(h.scenes.currentSceneName).not.toBe('A'); expect(h.seen).toHaveLength(0);
});

it('late preload completion cannot stop or navigate over a newer native run', async () => {
    const h = fixture(); let complete: (() => void) | undefined;
    h.preload.mockImplementationOnce(() => new Promise<void>(resolve => { complete = resolve; }));
    const pending = h.controller.runScene('A', h.target()); await settle();
    const newer = startNativeExecutionRun(h.flow)!; h.flow.pause(); h.state.set('newer', true); complete!();
    expect(await pending).toBe(false); await settle(); expect(isNativeExecutionRunCurrent(newer, h.flow)).toBe(true);
    expect(h.flow.isPaused).toBe(true); expect(h.state.get('newer')).toBe(true); expect(h.scenes.currentSceneName).not.toBe('A'); expect(h.seen).toHaveLength(0);
});
