import { expect, it, vi } from 'vitest';

import type { EngineDeps } from '../Engine';

import { Engine } from '../Engine';
import { EventBus } from '../managers/EventBus';
import { EvidenceManager } from '../managers/EvidenceManager';
import { FlowManager } from '../managers/FlowManager';
import { HistoryManager } from '../managers/HistoryManager';
import { SceneManager } from '../managers/SceneManager';
import { StateManager } from '../managers/StateManager';
import { beginEngineRestore } from '../runtime/engineRestoreOperation';
import { captureNativeExecutionRunIdentity, isNativeExecutionRunCurrent, startNativeExecutionRun, stopNativeExecutionRun } from '../runtime/executionRun';

async function fixture(start = true) {
    const events = new EventBus(), logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn() };
    const scenes = new SceneManager({ assets: { preloadSceneAssets: async () => {} }, events, logger });
    scenes.loadOwnedContent({ A: [{ duration: 0, type: 'wait' }, { duration: 1, type: 'wait' }, { duration: 2, type: 'wait' }] }); await scenes.jumpToScene('A');
    const flow = new FlowManager({ events, handlers: new Map(), logger: logger as never, scenes });
    const execute = vi.fn(), firstReset = vi.fn(), secondReset = vi.fn();
    flow.registerHandlers([{ autoNext: false, execute, reset: firstReset, type: 'wait' }, { execute() {}, reset: secondReset, type: 'custom' }]);
    const history = new HistoryManager(), items = new EvidenceManager(), state = new StateManager(events);
    items.loadDefinitions({ letter: { description: 'Letter', name: 'Letter', type: 'evidence' } });
    const clearAnimations = vi.fn(), clearDisplay = vi.fn(), releaseVoice = vi.fn(), stopAudio = vi.fn();
    const engine = new Engine({}, { animations: { clear: clearAnimations }, audio: { pauseVoiceLines: () => releaseVoice, stopAll: stopAudio }, display: { clearLayers: clearDisplay }, events, flow, history, items, scenes, state } as unknown as EngineDeps);
    let owner: object = {};
    const request = owner;
    const owns = () => owner === request;
    function populate() { history.push('', 'New story'); items.add('letter'); state.set('new', true); }
    function restart() { flow.stop(); const run = flow.start(); engine.pause(); populate(); return run!; }
    function supersede() { owner = {}; restart(); }
    populate(); if (start) flow.start(); await settle(); engine.pause();
    return { clearAnimations, clearDisplay, engine, events, execute, firstReset, flow, history, items, owns, releaseVoice, restart, scenes, secondReset, state, stopAudio, supersede };
}
async function settle() { for (let index = 0; index < 50; index++) await Promise.resolve(); }

it('does no cleanup or model work for an already stale clear owner', async () => {
    const h = await fixture();
    try {
        h.engine.clear(() => false);
        expect(h.clearDisplay).not.toHaveBeenCalled(); expect(h.clearAnimations).not.toHaveBeenCalled(); expect(h.stopAudio).not.toHaveBeenCalled();
        expect(h.firstReset).not.toHaveBeenCalled(); expect(h.releaseVoice).not.toHaveBeenCalled();
        expect(h.history.length).toBe(1); expect(h.items.getAll()).toHaveLength(1); expect(h.state.state).toEqual({ new: true }); expect(h.flow.isPaused).toBe(true);
    } finally { h.flow.destroy(); }
});

it('aborts old clear after audio cleanup starts and pauses a newer same-engine native run', async () => {
    const h = await fixture(); h.stopAudio.mockImplementation(h.supersede);
    try {
        h.engine.clear(h.owns); await settle();
        expect(h.firstReset).not.toHaveBeenCalled(); expect(h.secondReset).not.toHaveBeenCalled(); expect(h.releaseVoice).not.toHaveBeenCalled();
        expect(h.history.length).toBe(2); expect(h.items.getAll()).toHaveLength(1); expect(h.state.state).toEqual({ new: true }); expect(h.flow.isPaused).toBe(true);
    } finally { h.flow.destroy(); }
});

it('does not reset later handlers or newer models after a handler reset supersedes the clear', async () => {
    const h = await fixture(); h.firstReset.mockImplementation(h.supersede);
    try {
        h.engine.clear(h.owns); await settle();
        expect(h.firstReset).toHaveBeenCalledOnce(); expect(h.secondReset).not.toHaveBeenCalled(); expect(h.releaseVoice).not.toHaveBeenCalled();
        expect(h.history.length).toBe(2); expect(h.state.state).toEqual({ new: true }); expect(h.flow.isPaused).toBe(true);
    } finally { h.flow.destroy(); }
});

it.each(['scene', 'display', 'animations', 'voice', 'history', 'items', 'state'] as const)('stops old cleanup after the %s action creates newer work', async action => {
    const h = await fixture();
    if (action === 'scene') {
        const cancel = h.scenes.cancelSceneLoad.bind(h.scenes);
        vi.spyOn(h.scenes, 'cancelSceneLoad').mockImplementation(() => { cancel(); h.supersede(); });
    }
    if (action === 'display') h.clearDisplay.mockImplementation(h.supersede);
    if (action === 'animations') h.clearAnimations.mockImplementation(h.supersede);
    if (action === 'voice') h.releaseVoice.mockImplementation(h.supersede);
    if (action === 'history') {
        const clear = h.history.clear.bind(h.history);
        vi.spyOn(h.history, 'clear').mockImplementation(() => { clear(); h.supersede(); });
    }
    if (action === 'items') {
        const clear = h.items.clear.bind(h.items);
        vi.spyOn(h.items, 'clear').mockImplementation(() => { clear(); h.supersede(); });
    }
    if (action === 'state') {
        const clear = h.state.clear.bind(h.state);
        vi.spyOn(h.state, 'clear').mockImplementation(() => { clear(); h.supersede(); });
    }
    try {
        h.engine.clear(h.owns); await settle();
        expect(h.history.getAll().at(-1)?.text).toBe('New story'); expect(h.items.getAll()).toHaveLength(1);
        expect(h.state.state).toEqual({ new: true }); expect(h.flow.isPaused).toBe(true);
    } finally { h.flow.destroy(); }
});

it('stops before later cleanup when restore cancellation synchronously starts a newer request', async () => {
    const h = await fixture(), operation = beginEngineRestore(h.engine);
    operation.signal.addEventListener('abort', h.supersede, { once: true });
    try {
        h.engine.clear(h.owns); await settle();
        expect(operation.signal.aborted).toBe(true); expect(h.clearDisplay).not.toHaveBeenCalled(); expect(h.stopAudio).not.toHaveBeenCalled();
        expect(h.state.state).toEqual({ new: true }); expect(h.flow.isPaused).toBe(true);
    } finally { h.flow.destroy(); }
});

it('stops after the real checkpoint controller emits a synchronous superseding change event', async () => {
    const h = await fixture(), checkpoints = h.engine.checkpoints;
    h.events.once('checkpoint:changed', h.supersede);
    try {
        h.engine.clear(h.owns); await settle();
        expect(h.clearDisplay).not.toHaveBeenCalled(); expect(h.stopAudio).not.toHaveBeenCalled();
        expect(h.state.state).toEqual({ new: true }); expect(h.flow.isPaused).toBe(true);
    } finally { checkpoints.destroy(); h.flow.destroy(); }
});

it('default clear still completes ordinary presentation and model cleanup', async () => {
    const h = await fixture();
    try {
        h.engine.clear(); expect(h.clearDisplay).toHaveBeenCalledOnce(); expect(h.clearAnimations).toHaveBeenCalledOnce(); expect(h.stopAudio).toHaveBeenCalledOnce();
        expect(h.firstReset).toHaveBeenCalledOnce(); expect(h.secondReset).toHaveBeenCalledOnce(); expect(h.releaseVoice).toHaveBeenCalledOnce();
        expect(h.history.length).toBe(0); expect(h.items.getAll()).toEqual([]); expect(h.state.state).toEqual({}); expect(h.flow.isPaused).toBe(false);
    } finally { h.flow.destroy(); }
});

it('a refused handler reset does not retire native run ownership or invoke handlers', async () => {
    const h = await fixture(), run = startNativeExecutionRun(h.flow)!;
    try {
        h.flow.resetHandlers([], () => false);
        expect(isNativeExecutionRunCurrent(run, h.flow)).toBe(true); expect(h.firstReset).not.toHaveBeenCalled(); expect(h.secondReset).not.toHaveBeenCalled();
    } finally { h.flow.destroy(); }
});

it('keeps exclusions and aggregates all handler reset failures while ownership remains', async () => {
    const first = new Error('first'), h = await fixture(), second = new Error('second');
    try {
        h.flow.resetHandlers(['wait'], () => true); expect(h.firstReset).not.toHaveBeenCalled(); expect(h.secondReset).toHaveBeenCalledOnce();
        h.firstReset.mockImplementation(() => { throw first; }); h.secondReset.mockImplementation(() => { throw second; });
        let failure: unknown;
        try { h.flow.resetHandlers([], () => true); } catch (error) { failure = error; }
        expect(failure).toBeInstanceOf(AggregateError); expect((failure as AggregateError).errors).toEqual([first, second]);
    } finally { h.flow.destroy(); }
});

it('does not publish a stale handler failure or reset later handlers after supersession', async () => {
    const h = await fixture();
    h.firstReset.mockImplementation(() => { h.supersede(); throw new Error('old handler cleanup'); });
    try {
        expect(() => h.engine.clear(h.owns)).not.toThrow(); expect(h.secondReset).not.toHaveBeenCalled();
        expect(h.flow.isPaused).toBe(true); expect(h.state.state).toEqual({ new: true });
    } finally { h.flow.destroy(); }
});

it.each(['audio', 'handler'] as const)('fences a newer native start from %s cleanup even while request ownership remains true', async action => {
    const h = await fixture(); let newer: ReturnType<typeof startNativeExecutionRun>;
    const restart = () => { newer = h.restart(); };
    if (action === 'audio') h.stopAudio.mockImplementation(restart);
    else h.firstReset.mockImplementation(restart);
    try {
        h.engine.clear(() => true); await settle();
        expect(h.owns()).toBe(true); expect(isNativeExecutionRunCurrent(newer!, h.flow)).toBe(true);
        expect(h.secondReset).not.toHaveBeenCalled(); expect(h.releaseVoice).not.toHaveBeenCalled();
        expect(h.state.state).toEqual({ new: true }); expect(h.flow.isPaused).toBe(true);
    } finally { h.flow.destroy(); }
});

it('native run identity captures a never-started Flow and survives retirement/reset until any start', async () => {
    const h = await fixture(false), identity = captureNativeExecutionRunIdentity(h.flow)!;
    try {
        expect(identity()).toBe(true); h.flow.resetHandlers(); expect(identity()).toBe(true); h.flow.reset(); expect(identity()).toBe(true);
        h.flow.start(); expect(identity()).toBe(false);
    } finally { h.flow.destroy(); }
});

it('native run identity captures inactive stopped state without reviving when later runs stop', async () => {
    const h = await fixture(); h.flow.stop();
    const identity = captureNativeExecutionRunIdentity(h.flow)!;
    try {
        h.flow.resetHandlers(); h.flow.reset(); expect(identity()).toBe(true);
        h.flow.start(); expect(identity()).toBe(false); h.flow.stop(); expect(identity()).toBe(false);
    } finally { h.flow.destroy(); }
});

it('readonly identity refuses foreign owners and cannot grant native stop authority', async () => {
    const get = vi.fn(() => true), fake = Object.defineProperty({}, 'current', { get }), h = await fixture();
    try {
        expect(captureNativeExecutionRunIdentity(fake)).toBeUndefined(); expect(get).not.toHaveBeenCalled();
        const identity = captureNativeExecutionRunIdentity(h.flow)!;
        expect(identity()).toBe(true); expect(stopNativeExecutionRun(identity, h.flow)).toBe(false); expect(h.flow.isStarted).toBe(true);
    } finally { h.flow.destroy(); }
});

it('standalone default handler cleanup fences a direct newer native start without a request predicate', async () => {
    const h = await fixture(); let newer: ReturnType<typeof startNativeExecutionRun>;
    h.firstReset.mockImplementation(() => { newer = h.restart(); });
    try {
        h.flow.resetHandlers(); await settle(); expect(h.secondReset).not.toHaveBeenCalled();
        expect(isNativeExecutionRunCurrent(newer!, h.flow)).toBe(true); expect(h.flow.isPaused).toBe(true);
    } finally { h.flow.destroy(); }
});

it('clear also fences a direct native start from previously stopped preparation', async () => {
    const h = await fixture(false); let newer: ReturnType<typeof startNativeExecutionRun>;
    h.stopAudio.mockImplementation(() => { newer = h.restart(); });
    try {
        h.engine.clear(); await settle(); expect(h.firstReset).not.toHaveBeenCalled(); expect(h.state.state).toEqual({ new: true });
        expect(isNativeExecutionRunCurrent(newer!, h.flow)).toBe(true); expect(h.flow.isPaused).toBe(true);
    } finally { h.flow.destroy(); }
});

it('keeps default ordered clear behavior for a custom Flow without native identity registration', () => {
    const clear = vi.fn(), reset = vi.fn(), resetHandlers = vi.fn();
    const engine = new Engine({}, { animations: { clear }, audio: { stopAll: clear }, display: { clearLayers: clear }, events: new EventBus(),
        flow: { reset, resetHandlers }, history: { clear }, items: { clear }, scenes: { cancelSceneLoad: clear }, state: { clear } } as unknown as EngineDeps);
    expect(captureNativeExecutionRunIdentity(engine.flow)).toBeUndefined(); engine.clear();
    expect(resetHandlers).toHaveBeenCalledOnce(); expect(reset).toHaveBeenCalledOnce(); expect(clear).toHaveBeenCalledTimes(7);
});
