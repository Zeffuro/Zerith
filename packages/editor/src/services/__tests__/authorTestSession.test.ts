import type { EngineDeps, Script } from '@zeffuro/zerith-core';

import { ChoiceHandler, Engine, EventBus, EvidenceManager, FlowManager, HistoryManager, isNativeExecutionRunCurrent, SceneManager, SetHandler, startNativeExecutionRun, StateManager } from '@zeffuro/zerith-core';
import { Container } from 'pixi.js';
import { afterEach, expect, it, vi } from 'vitest';

import { commitJointModelRestore, prepareJointCheckpointRestore } from '../../../../core/src/runtime/jointModelRestore';
import { useProjectStore } from '../../store/storeBootstrap';
import { useEngineBridgeStore } from '../../store/useEngineBridgeStore';
import { useSettingsStore } from '../../store/useSettingsStore';
import { useWorkbenchStore } from '../../store/useWorkbenchStore';
import { getAuthorTestSession } from '../authorTestSession';

vi.mock('@pixi/sound', () => ({ sound: {} }));
vi.mock('@zeffuro/zerith-core', () => import('../../../../core/src/index'));
vi.mock('@zeffuro/zerith-core/schemas', () => import('../../../../core/src/schemas'));
vi.mock('@zeffuro/zerith-core/source', () => import('../../../../core/src/source'));
const cleanups: (() => void)[] = [];
const frames: FrameRequestCallback[] = [];

async function fixture(limits?: { actions: number; bytes: number }, script?: Script) {
    const authored: Record<string, Script> = { A: script ?? [{ key: 'score', type: 'set', value: 3 }, { lineId: 'gate', speaker: '', text: 'Waiting', type: 'dialogue' }] };
    const events = new EventBus(), logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn() }, state = new StateManager(events);
    const scenes = new SceneManager({ assets: { preloadSceneAssets: async () => {} }, events, logger });
    scenes.loadOwnedContent(authored); await scenes.jumpToScene('A');
    const flow = new FlowManager({ events, handlers: new Map(), logger: logger as never, scenes });
    const layer = new Container();
    const choice = new ChoiceHandler({ getLayer: () => layer, height: 500, width: 800 } as never, events, flow, {});
    flow.registerHandlers([new SetHandler(state), choice, { autoNext: false, execute() {}, type: 'dialogue' }]);
    const engine = new Engine({}, { animations: {}, assets: {}, audio: {}, display: {}, events, flow, history: new HistoryManager(), input: {},
        items: new EvidenceManager(), notifications: {}, overlay: {}, saves: {}, scenes, spritesheets: {}, startScreen: {}, state } as unknown as EngineDeps);
    useProjectStore.getState().setProject('/AuthorTest', []);
    useProjectStore.setState({ macros: {}, manifest: { scenes: { A: 'A.json' } }, sceneDocuments: {}, scenePaths: { A: '/AuthorTest/A.json' }, scenes: authored });
    useWorkbenchStore.setState({ activeTabId: 'A', tabs: [{ id: 'A', kind: 'script', path: '/AuthorTest/A.json', title: 'A' }] });
    useEngineBridgeStore.getState().setEngine(engine);
    const run = startNativeExecutionRun(flow)!; await settle();
    const session = getAuthorTestSession(engine, limits);
    cleanups.push(() => { session.dispose(); choice.reset(); flow.destroy(); layer.destroy({ children: true }); });
    return { authored, engine, events, flow, run, scenes, session, state };
}
async function settle() { for (let index = 0; index < 120; index++) await Promise.resolve(); }
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
    useEngineBridgeStore.getState().setEngine(undefined);
    frames.length = 0;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

it('requires explicit opt-in and records a detached real Engine variable override without touching global state', async () => {
    const h = await fixture(); h.state.setPersistent('global', 7); h.engine.readProgress.markRead('seen', 'scene.A');
    const persistent = h.state.persistentState, preferences = useSettingsStore.getState(), read = h.engine.readProgress.getAll(), system = h.state.system;
    expect(h.state.get('score')).toBe(3); expect(h.session.setVariable('score', 9)).toBe(false);
    expect(h.session.enable()).toBe(true); expect(h.session.setVariable('score', 9)).toBe(true);
    expect(h.state.get('score')).toBe(9); expect(isNativeExecutionRunCurrent(h.run, h.flow)).toBe(true);
    expect(h.state.persistentState).toBe(persistent); expect(h.state.getPersistent('global')).toBe(7);
    expect(h.engine.readProgress.getAll()).toEqual(read); expect(useSettingsStore.getState()).toBe(preferences); expect(h.state.system).toBe(system);
    const snapshot = h.session.getSnapshot(); expect(snapshot.modified).toBe(true);
    expect(snapshot.actions).toHaveLength(1); expect(snapshot.actions[0]).toMatchObject({ after: { present: true, value: 9 }, before: { present: true, value: 3 }, key: 'score', kind: 'variable', sequence: 1 });
    expect(snapshot.actions[0].execution).toBeDefined(); expect(Object.isFrozen(snapshot.actions[0].execution?.provenance)).toBe(true);
});

it('records add/delete distinctly and preserves the action ledger when author mode is disabled', async () => {
    const h = await fixture(); expect(h.session.enable()).toBe(true);
    expect(h.session.setVariable('new', { enabled: true })).toBe(true); expect(h.session.removeVariable('new')).toBe(true);
    expect(h.session.getSnapshot().actions.map(action => action.kind === 'variable' && [action.before.present, action.after.present])).toEqual([[false, true], [true, false]]);
    h.session.disable(); expect(h.session.setVariable('score', 8)).toBe(false); expect(h.state.get('score')).toBe(3);
    expect(h.session.getSnapshot()).toMatchObject({ enabled: false, modified: true }); expect(h.session.getSnapshot().actions).toHaveLength(2);
});

it('detaches the editable payload, runtime value and immutable action history from one another', async () => {
    const h = await fixture(), value = { nested: { score: 4 } }; expect(h.session.enable()).toBe(true);
    expect(h.session.setVariable('object', value)).toBe(true); value.nested.score = 100;
    expect(h.state.get('object')).toEqual({ nested: { score: 4 } });
    const action = h.session.getSnapshot().actions[0];
    if (action.kind !== 'variable') throw new Error('Expected a variable action.');
    const after = action.after;
    expect(after.present && after.value).toEqual({ nested: { score: 4 } }); expect(Object.isFrozen(after.present && after.value)).toBe(true);
});

it('pure snapshot/refresh and disposing the opt-in session never emit input or stop playback', async () => {
    const choose = vi.fn(), confirm = vi.fn(), h = await fixture(), run = h.run;
    h.events.on('input:choose', choose); h.events.on('input:confirm', confirm);
    expect(h.session.enable()).toBe(true); h.session.getSnapshot(); h.session.refresh(); h.session.dispose();
    expect(choose).not.toHaveBeenCalled(); expect(confirm).not.toHaveBeenCalled();
    expect(isNativeExecutionRunCurrent(run, h.flow)).toBe(true); expect(h.state.get('score')).toBe(3);
    expect(h.session.setVariable('score', 9)).toBe(false); expect(h.session.enable()).toBe(false);
});

it.each([Number.NaN, Infinity, undefined, new Date(0), 'x'.repeat(33 * 1024)])('refuses non-JSON or oversized override %s before mutating state', async value => {
    const h = await fixture(); expect(h.session.enable()).toBe(true);
    expect(h.session.setVariable('score', value)).toBe(false); expect(h.state.get('score')).toBe(3); expect(h.session.getSnapshot().actions).toHaveLength(0);
});

it('refuses cyclic objects and accessors without invoking them', async () => {
    const cyclic: Record<string, unknown> = {}, h = await fixture(), read = vi.fn(() => 1);
    cyclic.self = cyclic; expect(h.session.enable()).toBe(true);
    expect(h.session.setVariable('score', cyclic)).toBe(false);
    expect(h.session.setVariable('score', Object.defineProperty({}, 'value', { enumerable: true, get: read }))).toBe(false);
    expect(read).not.toHaveBeenCalled(); expect(h.state.get('score')).toBe(3);
});

it('refuses further edits before changing state when the complete action ledger is full', async () => {
    const h = await fixture({ actions: 1, bytes: 4096 }); expect(h.session.enable()).toBe(true);
    expect(h.session.setVariable('score', 9)).toBe(true); expect(h.session.setVariable('score', 10)).toBe(false);
    expect(h.state.get('score')).toBe(9); expect(h.session.getSnapshot().actions).toHaveLength(1);
});

it.each(['engine', 'project'] as const)('latches %s ABA replacement and refuses stale author mode', async kind => {
    const h = await fixture(); expect(h.session.enable()).toBe(true);
    if (kind === 'engine') { useEngineBridgeStore.getState().setEngine(undefined); useEngineBridgeStore.getState().setEngine(h.engine); }
    else { useProjectStore.setState({ projectPath: '/Other' }); useProjectStore.setState({ projectPath: '/AuthorTest' }); }
    expect(h.session.setVariable('score', 9)).toBe(false); expect(h.session.enable()).toBe(false);
    expect(h.state.get('score')).toBe(3); expect(h.session.getSnapshot().retired).toBe(true);
});

it('a newer same-Flow native run retires old author edits without stopping or resuming it', async () => {
    const h = await fixture(); expect(h.session.enable()).toBe(true);
    const newer = startNativeExecutionRun(h.flow)!; h.flow.pause();
    expect(h.session.setVariable('score', 9)).toBe(false); expect(h.session.refresh().enabled).toBe(false);
    expect(isNativeExecutionRunCurrent(newer, h.flow)).toBe(true); expect(h.flow.isPaused).toBe(true); expect(h.state.get('score')).toBe(3);
});

it('retires author mode when handler reset retires the native run without changing its identity', async () => {
    const h = await fixture();
    expect(h.session.enable()).toBe(true);
    h.flow.resetHandlers();
    expect(h.session.refresh().enabled).toBe(false);
    expect(h.session.setVariable('score', 9)).toBe(false);
    expect(h.session.getSnapshot().actions).toHaveLength(0);
});

it('source replacement refuses overrides until an explicit fresh matching source capture', async () => {
    const h = await fixture(); expect(h.session.enable()).toBe(true);
    useProjectStore.setState({ scenes: { A: h.authored.A.map(command => command.type === 'dialogue' ? { ...command, text: 'Changed' } : command) } });
    expect(h.session.setVariable('score', 9)).toBe(false); expect(h.session.refresh().enabled).toBe(false); expect(h.session.enable()).toBe(false);
    expect(h.state.get('score')).toBe(3);
});

it('matching source metadata replacement requires a fresh explicit opt-in and then permits edits', async () => {
    const h = await fixture(); expect(h.session.enable()).toBe(true);
    useWorkbenchStore.setState(state => ({ tabs: [...state.tabs] }));
    expect(h.session.setVariable('score', 9)).toBe(false); expect(h.session.enable()).toBe(true);
    expect(h.session.setVariable('score', 9)).toBe(true); expect(h.state.get('score')).toBe(9);
});

it('input inspection reentry cannot apply an old override to a newly started run', async () => {
    const h = await fixture(); expect(h.session.enable()).toBe(true); let newer: ReturnType<typeof startNativeExecutionRun>, once = true;
    const value = new Proxy({ value: 4 }, { ownKeys(target) { if (once) { once = false; newer = startNativeExecutionRun(h.flow); h.flow.pause(); } return Reflect.ownKeys(target); } });
    expect(h.session.setVariable('score', value)).toBe(false); expect(h.state.get('score')).toBe(3);
    expect(isNativeExecutionRunCurrent(newer!, h.flow)).toBe(true); expect(h.flow.isPaused).toBe(true); expect(h.session.getSnapshot().actions).toHaveLength(0);
});

it('a nested newer override owns the action and the superseded old edit stays unapplied', async () => {
    const h = await fixture(); expect(h.session.enable()).toBe(true); let once = true;
    const value = new Proxy({ value: 4 }, { ownKeys(target) { if (once) { once = false; expect(h.session.setVariable('newer', 1)).toBe(true); } return Reflect.ownKeys(target); } });
    expect(h.session.setVariable('score', value)).toBe(false); expect(h.state.get('score')).toBe(3); expect(h.state.get('newer')).toBe(1);
    expect(h.session.getSnapshot().actions.map(action => action.kind === 'variable' && action.key)).toEqual(['newer']);
});

it('keeps the same history across subscribers, toggles and playback runs', async () => {
    const first = vi.fn(), h = await fixture(), next = vi.fn();
    const detachFirst = h.session.subscribe(first);
    expect(h.session.enable()).toBe(true);
    expect(h.session.setVariable('score', 8)).toBe(true);
    detachFirst();
    const remounted = getAuthorTestSession(h.engine);
    expect(remounted).toBe(h.session);
    const detachNext = remounted.subscribe(next);
    remounted.disable();
    expect(remounted.enable()).toBe(true);
    expect(remounted.setVariable('score', 9)).toBe(true);
    h.flow.reset();
    expect(remounted.refresh().enabled).toBe(false);
    h.flow.stop();
    expect(remounted.enable()).toBe(false);
    startNativeExecutionRun(h.flow);
    await settle();
    expect(remounted.enable()).toBe(true);
    expect(remounted.setVariable('score', 10)).toBe(true);
    expect(remounted.getSnapshot().actions.map(action => [action.sequence, action.run.id])).toEqual([[1, 1], [2, 1], [3, 2]]);
    expect(first).toHaveBeenCalledTimes(2);
    expect(next).toHaveBeenCalled();
    detachNext();
});

it('latches a source ABA restored by an earlier reentrant store subscriber', async () => {
    const unsubscribe = useWorkbenchStore.subscribe((tabs, previous) => {
        if (tabs.tabs.length === 0 && previous.tabs.length > 0) useWorkbenchStore.setState({ tabs: previous.tabs });
    });
    cleanups.push(unsubscribe);
    const h = await fixture();
    expect(h.session.enable()).toBe(true);
    const original = useWorkbenchStore.getState().tabs;
    useWorkbenchStore.setState({ tabs: [] });
    expect(useWorkbenchStore.getState().tabs).toBe(original);
    expect(h.session.setVariable('score', 9)).toBe(false);
    expect(h.session.refresh().enabled).toBe(false);
    expect(h.state.get('score')).toBe(3);
});

it('latches an Engine ABA restored by an earlier reentrant store subscriber', async () => {
    const unsubscribe = useEngineBridgeStore.subscribe((bridge, previous) => {
        if (!bridge.engine && previous.engine) useEngineBridgeStore.getState().setEngine(previous.engine);
    });
    cleanups.push(unsubscribe);
    const h = await fixture();
    expect(h.session.enable()).toBe(true);
    useEngineBridgeStore.getState().setEngine(undefined);
    expect(useEngineBridgeStore.getState().engine).toBe(h.engine);
    expect(h.session.setVariable('score', 9)).toBe(false);
    expect(h.session.refresh().retired).toBe(true);
    expect(h.state.get('score')).toBe(3);
});

it('counts escaped UTF-8 bytes before changing state and supports own prototype-like keys', async () => {
    const h = await fixture();
    expect(h.session.enable()).toBe(true);
    expect(h.session.setVariable('score', '\uD800'.repeat(6000))).toBe(false);
    expect(h.state.get('score')).toBe(3);
    expect(h.session.setVariable('__proto__', JSON.parse('{"__proto__":{"constructor":7}}'))).toBe(true);
    expect(Object.getPrototypeOf(h.state.state)).toBe(Object.prototype);
    expect(Object.hasOwn(h.state.state, '__proto__')).toBe(true);
    expect(h.state.get('__proto__')).toEqual(JSON.parse('{"__proto__":{"constructor":7}}'));
});

async function choiceFixture(limits?: { actions: number; bytes: number }) {
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback));
    return fixture(limits, [
        { options: [{ label: 'Left', labelId: 'left' }, { commands: [{ key: 'route', type: 'set', value: 'right' }], label: 'Right', labelId: 'right' }], type: 'choice' },
        { speaker: '', text: 'Waiting', type: 'dialogue' },
    ]);
}

it('forces the exact shown option once through native selection and stores detached action metadata', async () => {
    const h = await choiceFixture(), input = vi.fn(), selected = vi.fn();
    h.events.on('input:choose', input);
    h.events.on('choice:selected', selected);
    expect(h.session.getSnapshot().shownChoice).toBeUndefined();
    expect(h.session.enable()).toBe(true);
    const choice = h.session.getSnapshot().shownChoice!;
    const option = choice.options[1];
    expect(h.session.forceChoice(choice, { ...option })).toBe(false);
    expect(h.session.forceChoice({ ...choice }, option)).toBe(false);
    expect(h.session.forceChoice(choice, option)).toBe(true);
    expect(h.session.forceChoice(choice, option)).toBe(false);
    for (const callback of frames.splice(0)) callback(0);
    await settle();
    expect(input).not.toHaveBeenCalled();
    expect(selected).toHaveBeenCalledExactlyOnceWith(1, 'Right');
    expect(h.state.get('route')).toBe('right');
    const [action] = h.session.getSnapshot().actions;
    expect(action).toMatchObject({ kind: 'choice', option, outcome: 'selected', run: { id: 1 }, sequence: 1, source: { backing: { file: '/AuthorTest/A.json' } }, stopped: false });
    if (action.kind !== 'choice') throw new Error('Expected a choice action.');
    expect(action.option).not.toBe(option);
    expect(action.execution).not.toBe(choice.execution);
    expect(Object.isFrozen(action.option)).toBe(true);
});

it('reserves the shared ledger before choice confirmation can run', async () => {
    const h = await choiceFixture({ actions: 1, bytes: 4096 }), selected = vi.fn();
    h.events.on('choice:selected', selected);
    expect(h.session.enable()).toBe(true);
    const choice = h.session.getSnapshot().shownChoice!;
    expect(h.session.setVariable('score', 3)).toBe(true);
    expect(h.session.forceChoice(choice, choice.options[1])).toBe(false);
    expect(h.session.getSnapshot().shownChoice).toBe(choice);
    expect(h.session.getSnapshot().status).toContain('history is full');
    expect(selected).not.toHaveBeenCalled();
    expect(h.state.get('route')).toBeUndefined();
});

it('records partial confirmation in the original Engine after a callback retires its project', async () => {
    const h = await choiceFixture();
    expect(h.session.enable()).toBe(true);
    const choice = h.session.getSnapshot().shownChoice!;
    const selected = vi.fn(() => {
        expect(h.session.setVariable('interleaved', 1)).toBe(false);
        expect(h.session.forceChoice(choice, choice.options[0])).toBe(false);
        useProjectStore.setState({ projectPath: '/Other' });
    });
    h.events.on('choice:selected', selected);
    expect(h.session.forceChoice(choice, choice.options[1])).toBe(true);
    expect(selected).toHaveBeenCalledOnce();
    expect(h.session.getSnapshot()).toMatchObject({ actions: [{ kind: 'choice', outcome: 'aborted', stage: 'selected-event', stopped: true }],
        enabled: false, modified: true, retired: true });
    expect(h.state.get('route')).toBeUndefined();
    expect(h.state.get('interleaved')).toBeUndefined();
    expect(h.session.getSnapshot().status).toContain('aborted');
});

it('reenables for a genuinely shown quiet-restored choice and refuses the old capability', async () => {
    const h = await choiceFixture();
    expect(h.session.enable()).toBe(true);
    const old = h.session.getSnapshot().shownChoice!;
    const checkpoint = h.flow.captureContinuationCheckpoint();
    h.events.emit('input:choose', 0);
    for (const callback of frames.splice(0)) callback(0);
    await settle();
    const plan = await prepareJointCheckpointRestore(h.scenes, h.flow, checkpoint);
    commitJointModelRestore(h.scenes, h.flow, plan);
    startNativeExecutionRun(h.flow);
    await settle();
    expect(h.flow.isRestoringPresentation).toBe(true);
    expect(h.session.refresh().enabled).toBe(false);
    expect(h.session.enable()).toBe(true);
    const restored = h.session.getSnapshot().shownChoice!;
    expect(restored).toBeDefined();
    expect(restored).not.toBe(old);
    expect(h.session.forceChoice(old, old.options[1])).toBe(false);
    expect(h.session.forceChoice(restored, restored.options[1])).toBe(true);
    for (const callback of frames.splice(0)) callback(0);
    await settle();
    expect(h.state.get('route')).toBe('right');
    expect(h.session.getSnapshot().actions).toMatchObject([{ kind: 'choice', outcome: 'selected', run: { id: 2 } }]);
});
