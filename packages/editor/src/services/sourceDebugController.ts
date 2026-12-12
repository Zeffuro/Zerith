import type { ExecutionContext, NativeExecutionRun, RuntimeCheckpointHandle, RuntimeCheckpointMetadata } from '@zeffuro/zerith-core';

import { captureNativeExecutionRun, captureNativeExecutionRunIdentity, captureNativeRestoreIdentity, Engine, EventBus, FlowManager, holdNativeExecutionEntry, isNativeExecutionRunCurrent, registerEngineDisposal, SceneManager, startNativeExecutionRun, stopNativeExecutionRun } from '@zeffuro/zerith-core';

import type { DebugProjectSources } from './debugProjectSources';
import type { DebugRunSnapshot } from './debugRunSession';
import type { DebugSourceBindings } from './debugSourceBindings';
import type { DebugSourceTarget } from './debugSourceTargets';

import { useProjectStore } from '../store/storeBootstrap';
import { useEngineBridgeStore } from '../store/useEngineBridgeStore';
import { claimDebugExecution } from './debugExecutionScope';
import { captureDebugProjectSources } from './debugProjectSources';
import { captureDebugPrototype } from './debugSourceBindingGuards';
import { captureDebugSourceBindings } from './debugSourceBindings';
import { validateDebugSourceExecution } from './debugSourceValidation';
import { createNativeDebugRunSession } from './nativeDebugRunSession';
import { refreshStoppedPreviewLocalization } from './previewLocalization';
import { isPreviewExecutionCurrent, preparePreviewExecution, startPreparedPreviewExecution } from './previewSourceGate';
import { captureReadFields } from './readAnalyticsOwnership';

export type SourceDebugSnapshot = Readonly<{
    active: boolean;
    checkpoints: readonly DebugCheckpoint[];
    commands: number;
    outcome?: 'cancelled' | 'failed' | 'reached' | 'unreached';
    phase: 'loading' | DebugRunSnapshot['phase'];
    scenes: readonly string[];
    selected?: DebugRunSnapshot;
    status: string;
    targets: readonly DebugSourceTarget[];
}>;

type DebugCheckpoint = Readonly<{ handle: RuntimeCheckpointHandle; key: string; metadata: Readonly<RuntimeCheckpointMetadata> }>;
type Mode = {
    abort: AbortController; batch?: DebugSourceBindings; budget: boolean; checkpoint?: boolean;
    claim: ReturnType<typeof claimDebugExecution>; closed: boolean; commands: number; identity?: () => boolean; loading: boolean; oneShot: boolean;
    outcome?: SourceDebugSnapshot['outcome']; releaseStartup?: () => void; remove?: () => void; run?: NativeExecutionRun;
    session?: ReturnType<typeof createNativeDebugRunSession>; staging?: DebugProjectSources; target: string; timer?: ReturnType<typeof setTimeout>;
};
const nativeStop = Reflect.get<FlowManager, 'stop'>(FlowManager.prototype, 'stop');
const nativeHold = Reflect.get<FlowManager, 'acquireSuspension'>(FlowManager.prototype, 'acquireSuspension');
const nativePause = Reflect.get<FlowManager, 'pause'>(FlowManager.prototype, 'pause');
const nativeLoad = Reflect.get<SceneManager, 'loadOwnedContent'>(SceneManager.prototype, 'loadOwnedContent');
const nativeJump = Reflect.get<SceneManager, 'jumpToScene'>(SceneManager.prototype, 'jumpToScene');
const nativeNavigation = Reflect.get<SceneManager, 'getOwnedNavigation'>(SceneManager.prototype, 'getOwnedNavigation');
// eslint-disable-next-line @typescript-eslint/unbound-method -- Call only with the captured native Flow receiver.
const nativeQuiet = Object.getOwnPropertyDescriptor(FlowManager.prototype, 'isRestoringPresentation')!.get!;
type Subscription = (this: EventBus, event: 'flow:execution', listener: (execution: ExecutionContext) => void) => void;
const nativeOff: Subscription = Reflect.get(EventBus.prototype, 'off'), nativeOn: Subscription = Reflect.get(EventBus.prototype, 'on');
const engineCurrent = captureDebugPrototype(Engine.prototype), eventsCurrent = captureDebugPrototype(EventBus.prototype), flowCurrent = captureDebugPrototype(FlowManager.prototype), sceneCurrent = captureDebugPrototype(SceneManager.prototype);
const defaultLimits = Object.freeze({ commands: 10_000, milliseconds: 60_000 });
const controllers = new WeakMap<Engine, ReturnType<typeof createSourceDebugController>>();

export function createSourceDebugController(engine: Engine, limits: Readonly<{ commands: number; milliseconds: number }> = defaultLimits) {
    if (!Number.isSafeInteger(limits.commands) || limits.commands < 1 || limits.commands > 200_000
        || !Number.isSafeInteger(limits.milliseconds) || limits.milliseconds < 1 || limits.milliseconds > 600_000) throw new Error('Invalid debugger limits.');
    const events = engine.events, flow = engine.flow, scenes = engine.scenes;
    const hostFields = captureReadFields(useProjectStore.getState(), ['projectGeneration', 'projectPath']);
    let disposed = false, retired = false, sequence = 0;
    let mode: Mode | undefined;
    const checkpointKeys = new WeakMap<RuntimeCheckpointHandle, string>();
    let checkpoints: readonly DebugCheckpoint[] = Object.freeze([]), checkpointsDirty = true, nextCheckpointKey = 0;
    let names: readonly string[] = Object.freeze([]), targets: readonly DebugSourceTarget[] = Object.freeze([]);
    let snapshot: SourceDebugSnapshot = Object.freeze({ active: false, checkpoints, commands: 0, phase: 'idle', scenes: names, status: 'Refresh project targets to begin.', targets });
    const host = () => {
        if (!engineCurrent(engine) || !flowCurrent(flow) || !sceneCurrent(scenes) || !eventsCurrent(events)
            || useEngineBridgeStore.getState().engine !== engine || !hostFields(useProjectStore.getState())
            || Object.getOwnPropertyDescriptor(engine, 'flow')?.value !== flow || Object.getOwnPropertyDescriptor(engine, 'scenes')?.value !== scenes
            || Object.getOwnPropertyDescriptor(engine, 'events')?.value !== events || Object.getOwnPropertyDescriptor(engine, 'destroyed')?.value !== false) retired = true;
        return !disposed && !retired;
    };
    const publish = (status: string, outcome = mode?.outcome) => {
        const selected = mode?.session?.getSnapshot();
        snapshot = Object.freeze({ active: !!mode, checkpoints, commands: mode?.commands ?? 0, outcome, phase: retired ? 'retired' : (mode?.loading ? 'loading' : selected?.phase ?? 'idle'), scenes: names, selected, status, targets });
    };
    const checkpointChanged = () => { checkpointsDirty = true; };
    events.on('checkpoint:changed', checkpointChanged);
    let previousStarted = flow.isStarted;
    const refreshCheckpoints = () => {
        if (flow.isStarted !== previousStarted) checkpointChanged();
        previousStarted = flow.isStarted;
        if (!checkpointsDirty || !host()) return;
        checkpointsDirty = false;
        const entries = engine.checkpoints.list();
        if (!host()) return;
        checkpoints = Object.freeze(entries.map(({ handle, metadata }) => {
            let key = checkpointKeys.get(handle);
            if (key === undefined) { key = String(++nextCheckpointKey); checkpointKeys.set(handle, key); }
            return Object.freeze({ handle, key, metadata: Object.freeze(metadata) });
        }));
    };
    const current = (entry: Mode) => host() && mode === entry && !entry.closed && entry.claim.current()
        && (!entry.identity || entry.identity()) && (!entry.run || isNativeExecutionRunCurrent(entry.run, flow));
    const hasHeldEntry = (entry = mode) => {
        const phase = entry?.session?.getSnapshot().phase;
        return phase === 'held' || phase === 'source-stale';
    };
    const close = (entry: Mode | undefined, stop: boolean) => {
        if (!entry || entry.closed) return;
        entry.closed = true;
        if (mode === entry) mode = undefined;
        clearTimeout(entry.timer); entry.abort.abort(); entry.remove?.();
        if (stop && entry.run && stopNativeExecutionRun(entry.run, flow)) checkpointChanged();
        if (hasHeldEntry(entry)) checkpointChanged();
        entry.session?.dispose(); entry.batch?.dispose(); entry.staging?.dispose(); entry.staging = undefined;
        entry.releaseStartup?.(); entry.releaseStartup = undefined;
        entry.claim.dispose();
    };
    const fail = (entry: Mode, status: string, outcome: SourceDebugSnapshot['outcome'] = 'failed') => {
        if (mode !== entry) return;
        close(entry, true); if (!mode) publish(status, outcome);
    };
    const changedHost = () => { if (!host()) { sequence++; close(mode, true); checkpoints = Object.freeze([]); publish('The preview owner changed.'); } };
    const unsubscribe = [useProjectStore.subscribe(changedHost), useEngineBridgeStore.subscribe(changedHost)];
    const cleanup: { unregister?: () => void } = {};
    const dispose = () => {
        if (disposed) return;
        sequence++; close(mode, true); disposed = true;
        events.off('checkpoint:changed', checkpointChanged);
        for (const remove of unsubscribe) remove(); cleanup.unregister?.(); publish('Debugger closed.');
    };
    cleanup.unregister = registerEngineDisposal(engine, dispose);
    const prepare = (request: number, purpose: string) => {
        const identity = captureNativeExecutionRunIdentity(flow);
        if (!identity || !host()) throw new Error('A default native preview is required.');
        const owner = () => request === sequence && host() && identity();
        const token = preparePreviewExecution(engine, purpose, true, 'inspect');
        if (!token || !owner()) throw new Error('Validate the current source before debugging.');
        const source = captureDebugProjectSources(engine, owner);
        if (source.status !== 'ready' || !source.verify() || !owner()) { source.dispose(); throw new Error(source.issues[0] ?? 'Project source changed.'); }
        if (source.index?.status === 'ready') targets = source.index.targets;
        names = source.names;
        return { identity, owner, source, token };
    };
    const attach = (entry: Mode) => {
        entry.session = createNativeDebugRunSession(engine, () => current(entry));
        if (!current(entry)) { entry.session.dispose(); return; }
        const seen = new WeakSet<ExecutionContext>();
        const observe = (execution: ExecutionContext) => {
            if (!current(entry) || nativeQuiet.call(flow)) return;
            const lease = holdNativeExecutionEntry(flow, execution);
            if (!lease) return;
            try {
                entry.run ??= captureNativeExecutionRun(lease, flow, execution);
                if (entry.run) entry.identity = undefined;
                if (!current(entry)) return;
                if (!seen.has(execution)) { seen.add(execution); entry.commands++; }
                const selected = entry.session?.getSnapshot();
                if (selected?.phase === 'held' || selected?.phase === 'source-stale') {
                    entry.budget = false; clearTimeout(entry.timer); entry.outcome = 'reached'; publish('Stopped before the selected command.');
                } else if (entry.budget && entry.commands > limits.commands) fail(entry, 'Target not reached within the command limit.', 'unreached');
            } finally { lease.release(); }
        };
        nativeOn.call(events as EventBus, 'flow:execution', observe);
        entry.remove = () => { nativeOff.call(events as EventBus, 'flow:execution', observe); };
    };
    const begin = (oneShot: boolean, identity: () => boolean, target: string) => {
        const entry: Mode = { abort: new AbortController(), budget: true, claim: claimDebugExecution(engine), closed: false, commands: 0, identity, loading: true, oneShot, target };
        mode = entry;
        entry.timer = setTimeout(() => { if (mode === entry) fail(entry, 'Target not reached within the time limit.', 'unreached'); }, limits.milliseconds);
        return entry;
    };
    const startEntry = (entry: Mode, request: number) => {
        entry.identity = undefined;
        const run = startNativeExecutionRun(flow);
        if (!run || request !== sequence || mode !== entry || !isNativeExecutionRunCurrent(run, flow)) throw new Error('Playback changed before the run could start.');
        entry.run = run;
    };
    const pull = () => {
        refreshCheckpoints();
        if (mode) {
            const entry = mode;
            if (current(entry)) {
                if (entry.loading && entry.checkpoint && !entry.staging?.current()) fail(entry, 'Project source changed during checkpoint restoration.');
                else {
                    entry.session?.refresh();
                    publish(entry.loading ? (entry.checkpoint ? 'Restoring live checkpoint.' : 'Loading validated scene entry.') : (entry.outcome === 'reached' ? 'Stopped before the selected command.' : 'Running toward the target; normal dialogue and choices still require input.'));
                }
            }
            else { close(entry, false); publish('Playback was superseded.'); }
        } else if (snapshot.checkpoints !== checkpoints) publish(snapshot.status, snapshot.outcome);
        return snapshot;
    };
    return {
        armCurrent: (target: string) => {
            if (mode?.loading) return false;
            const request = ++sequence;
            let entry: Mode | undefined;
            try {
                const prepared = prepare(request, 'debug arm current');
                prepared.source.dispose();
                const batch = captureDebugSourceBindings(engine, () => host());
                if (!validateDebugSourceExecution(engine, batch, prepared.owner)) { batch.dispose(); throw new Error('Current playback has no matching project source. Run from a scene entry.'); }
                const binding = batch.bindings.find(value => value.target.key === target);
                if (!binding) { batch.dispose(); throw new Error('Choose an exact current target.'); }
                if (mode?.session?.getSnapshot().execution) { batch.dispose(); throw new Error('Continue or cancel the held entry before arming another breakpoint.'); }
                close(mode, false);
                if (!prepared.owner()) { batch.dispose(); return false; }
                entry = begin(false, prepared.identity, target); entry.batch = batch; entry.loading = false;
                attach(entry);
                if (!entry.session?.arm([binding])) throw new Error('The selected breakpoint is unavailable.');
                publish('Breakpoint armed for the next matching command.'); return true;
            } catch (error) {
                if (entry && mode === entry) close(entry, false);
                publish(error instanceof Error ? error.message : 'Breakpoint unavailable.'); return false;
            }
        },
        cancel: () => { const request = ++sequence; close(mode, true); if (request === sequence && !mode) publish('Debugger cancelled.', 'cancelled'); },
        continue: () => {
            const entry = mode, request = ++sequence;
            if (!entry || !current(entry) || entry.loading) return false;
            try {
                const token = preparePreviewExecution(engine, 'debug continue', true, 'continue');
                if (!token || request !== sequence || !current(entry)) return false;
                const batch = captureDebugSourceBindings(engine, () => host());
                if (!validateDebugSourceExecution(engine, batch, () => request === sequence && current(entry))) { batch.dispose(); publish('Current source cannot resume this entry. Refresh or restart from a scene entry.'); return false; }
                const selection = entry.session?.getSnapshot();
                const held = selection?.phase === 'held' || selection?.phase === 'source-stale';
                const bindings = batch.bindings.filter(value => (entry.checkpoint ? value.sourceTargetKey : value.target.key) === entry.target);
                const binding = held ? bindings.find(value => value.target.key === selection.target?.key) : undefined;
                if (!entry.session || bindings.length === 0 || !(held ? binding && entry.session.rebindHeld(binding, bindings) : entry.session.arm(bindings))) { batch.dispose(); return false; }
                const previous = entry.batch; entry.batch = batch; previous?.dispose();
                if (held && !entry.session.continue()) return false;
                engine.resume(() => request === sequence && current(entry) && isPreviewExecutionCurrent(token));
                if (request !== sequence || !current(entry)) return false;
                if (held && entry.oneShot) { close(entry, false); publish('Target continued.', 'reached'); }
                else { entry.outcome = undefined; publish('Continuing with the breakpoint armed.'); }
                return true;
            } catch { if (mode === entry) publish('Source validation failed; the entry remains stopped.'); return false; }
        },
        dispose,
        getSnapshot: () => snapshot,
        inspect: () => {
            if (mode?.loading) return false;
            const request = ++sequence;
            try {
                const prepared = prepare(request, 'debug targets');
                prepared.source.dispose(); checkpointChanged(); refreshCheckpoints();
                if (request !== sequence || !host()) return false;
                publish('Project targets refreshed.'); return true;
            }
            catch (error) { if (request === sequence) publish(error instanceof Error ? error.message : 'Project targets unavailable.'); return false; }
        },
        pull,
        runCheckpoint: async (handle: RuntimeCheckpointHandle, target: string, oneShot = true) => {
            if (mode?.loading) return false;
            const request = ++sequence;
            let batch: DebugSourceBindings | undefined, entry: Mode | undefined, staged: DebugProjectSources | undefined;
            try {
                const restoreIdentity = captureNativeRestoreIdentity(engine);
                if (!restoreIdentity) throw new Error('A default native preview is required.');
                const prepared = prepare(request, 'debug run from checkpoint');
                staged = prepared.source;
                if (!isPreviewExecutionCurrent(prepared.token)) throw new Error('Continue or restart Preview before using a checkpoint.');
                if (hasHeldEntry()) throw new Error('Continue or cancel the held entry before using a checkpoint.');
                if (!engine.checkpoints.list().some(checkpoint => checkpoint.handle === handle)) {
                    checkpointChanged(); refreshCheckpoints();
                    throw new Error('Choose a current live checkpoint.');
                }
                batch = captureDebugSourceBindings(engine, () => host());
                const bindings = batch.bindings.filter(value => value.sourceTargetKey === target);
                if (bindings.length === 0 || !validateDebugSourceExecution(engine, batch, prepared.owner)) throw new Error('Choose a target in the current validated preview.');
                if (hasHeldEntry()) throw new Error('Continue or cancel the held entry before using a checkpoint.');
                if (!restoreIdentity()) throw new Error('A newer restore already owns playback.');
                close(mode, false);
                if (!prepared.owner() || !restoreIdentity()) return false;
                entry = begin(oneShot, prepared.identity, target); entry.checkpoint = true;
                entry.staging = staged; staged = undefined; entry.batch = batch; batch = undefined;
                const owned = () => request === sequence && !!entry && current(entry) && entry.staging?.current() === true && isPreviewExecutionCurrent(prepared.token);
                publish('Restoring live checkpoint.');
                const navigation = nativeNavigation.call(scenes as SceneManager);
                entry.releaseStartup = nativeHold.call(flow as FlowManager);
                nativePause.call(flow as FlowManager);
                if (!owned() || !restoreIdentity() || nativeNavigation.call(scenes as SceneManager) !== navigation) throw new Error('Playback changed before checkpoint restoration.');
                const pending = engine.restoreCheckpoint(handle, { owns: owned, restart: false, signal: entry.abort.signal });
                const restored = await waitOwned(pending, entry.abort.signal);
                if (!restored || !owned()) return false;
                if (!validateDebugSourceExecution(engine, entry.batch, owned) || !restored.value.isCurrent()) throw new Error('The restored checkpoint or its source was superseded.');
                attach(entry);
                if (!entry.session?.arm(bindings) || !owned() || !restored.value.isCurrent()) throw new Error('The selected checkpoint or target is unavailable.');
                startEntry(entry, request);
                entry.loading = false; entry.staging.dispose(); entry.staging = undefined;
                entry.releaseStartup(); entry.releaseStartup = undefined;
                pull(); return true;
            } catch (error) {
                if (entry && mode === entry) fail(entry, error instanceof Error ? error.message : 'Checkpoint run failed.');
                else if (request === sequence) publish(error instanceof Error ? error.message : 'Checkpoint run failed.', 'failed');
                return false;
            } finally {
                if (entry?.loading && mode === entry) { close(entry, false); if (!mode) publish('Checkpoint restoration was cancelled.', 'cancelled'); }
                batch?.dispose(); staged?.dispose();
            }
        },
        runScene: async (scene: string, target: string, oneShot = true) => {
            const request = ++sequence;
            let entry: Mode | undefined;
            try {
                const prepared = prepare(request, 'debug run from scene');
                if (!prepared.source.names.includes(scene) || !targets.some(value => value.key === target)) { prepared.source.dispose(); throw new Error('Choose an exact current scene and target.'); }
                const token = startPreparedPreviewExecution(prepared.token);
                if (!token || !prepared.owner()) { prepared.source.dispose(); return false; }
                close(mode, true);
                if (!prepared.owner()) { prepared.source.dispose(); return false; }
                entry = begin(oneShot, prepared.identity, target); entry.staging = prepared.source;
                const owned = () => request === sequence && !!entry && current(entry) && entry.staging?.verify() === true;
                publish('Loading validated scene entry.');
                nativeStop.call(flow as FlowManager); if (!owned()) return false;
                engine.clear(owned); if (!owned()) return false;
                if (!refreshStoppedPreviewLocalization(engine) || !owned()) return false;
                nativeLoad.call(scenes as SceneManager, prepared.source.scenes!, prepared.source.macros!, owned);
                if (!owned()) return false;
                useEngineBridgeStore.getState().setPreviewSourceFile(engine, undefined);
                const loaded = await waitOwned(nativeJump.call(scenes as SceneManager, scene, 0, owned), entry.abort.signal);
                if (!loaded || !owned() || !isPreviewExecutionCurrent(token)
                    || engine.currentSceneName !== scene || engine.currentIndex !== 0) return false;
                const batch = captureDebugSourceBindings(engine, () => host());
                if (!batch.verify() || !owned()) { batch.dispose(); throw new Error('Runtime source differs from the validated project.'); }
                entry.batch = batch; attach(entry);
                const binding = batch.bindings.find(value => value.target.key === target);
                if (!binding || !entry.session?.arm([binding])) throw new Error('The selected breakpoint is unavailable.');
                entry.loading = false; entry.staging.dispose(); entry.staging = undefined;
                const release = nativeHold.call(flow as FlowManager);
                try { startEntry(entry, request); } finally { release(); }
                pull(); return true;
            } catch (error) {
                if (entry && mode === entry) fail(entry, error instanceof Error ? error.message : 'Debugger run failed.');
                else if (request === sequence) publish(error instanceof Error ? error.message : 'Debugger run failed.', 'failed');
                return false;
            } finally {
                if (entry?.loading && mode === entry) { close(entry, true); if (!mode) publish('Scene loading was cancelled.', 'cancelled'); }
                entry?.staging?.dispose(); if (entry) entry.staging = undefined;
            }
        },
    };
}

export function findSourceDebugController(engine: Engine) { return controllers.get(engine); }

export function getSourceDebugController(engine: Engine) {
    let controller = controllers.get(engine);
    if (!controller) { controller = createSourceDebugController(engine); controllers.set(engine, controller); }
    return controller;
}

async function waitOwned<T>(pending: Promise<T>, signal: AbortSignal): Promise<{ value: T } | void> {
    return await new Promise((resolve, reject) => {
        let done = false;
        const finish = (settle: () => void) => { if (done) return; done = true; signal.removeEventListener('abort', abort); settle(); };
        const abort = () => { finish(() => { resolve(); }); };
        signal.addEventListener('abort', abort, { once: true });
        if (signal.aborted) abort();
        void pending.then(value => { finish(() => { resolve({ value }); }); }, (error: unknown) => {
            finish(() => { reject(error instanceof Error ? error : new Error('Preview startup failed.', { cause: error })); });
        });
    });
}
