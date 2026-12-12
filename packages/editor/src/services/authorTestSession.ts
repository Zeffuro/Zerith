import type { ExecutionContext, NativeShownChoice, NativeShownChoiceOption, NativeShownChoiceSelection } from '@zeffuro/zerith-core';

import { captureNativeExecutionRunLifetime, captureNativeShownChoice, chooseNativeShownChoiceOption, Engine, FlowManager, registerEngineDisposal, SceneManager, StateManager } from '@zeffuro/zerith-core';

import type { AuthorTestValue } from './authorTestValues';
import type { DebugSourceBindings } from './debugSourceBindings';
import type { NarrativeSourceDescriptor } from './narrativeSourceBacking';

import { useProjectStore } from '../store/storeBootstrap';
import { useEngineBridgeStore } from '../store/useEngineBridgeStore';
import { AuthorTestInputError, captureAuthorTestAction, captureAuthorTestValue, makeAuthorTestValue, validateAuthorTestKey } from './authorTestValues';
import { captureDebugPrototype } from './debugSourceBindingGuards';
import { captureDebugSourceBindings } from './debugSourceBindings';
import { describeNarrativeBacking } from './narrativeSourceBacking';
import { captureReadFields } from './readAnalyticsOwnership';

export type AuthorTestAction = ((NativeShownChoiceSelection & Readonly<{ kind: 'choice' }>)
    | Readonly<{ after: AuthorTestValue; before: AuthorTestValue; key: string; kind: 'variable' }>) & ActionBoundary;
export type AuthorTestSnapshot = Readonly<{
    actions: readonly AuthorTestAction[];
    enabled: boolean;
    modified: boolean;
    retired: boolean;
    shownChoice?: NativeShownChoice;
    status: string;
}>;
type ActionBoundary = Readonly<{
    execution?: ExecutionContext;
    run: Run;
    sequence: number;
    source: Readonly<{ backing?: NarrativeSourceDescriptor; projectGeneration: number; projectPath: string; treeRevision: number }>;
}>;
type Limits = Readonly<{ actions: number; bytes: number }>;
type Mode = { batch: DebugSourceBindings; run: Run; validRun: () => boolean };
type Run = Readonly<{ generation: number; id: number }>;

const engineCurrent = captureDebugPrototype(Engine.prototype);
const flowCurrent = captureDebugPrototype(FlowManager.prototype);
const sceneCurrent = captureDebugPrototype(SceneManager.prototype);
const stateCurrent = captureDebugPrototype(StateManager.prototype);
const nativeNavigation = Reflect.get<SceneManager, 'getOwnedNavigation'>(SceneManager.prototype, 'getOwnedNavigation');
const nativeSet = Reflect.get<StateManager, 'set'>(StateManager.prototype, 'set');
const defaultLimits = Object.freeze({ actions: 128, bytes: 256 * 1024 });
const disabledStatus = 'Author-test overrides are disabled.';
const changedStatus = 'Playback or source changed. Enable author-test mode again.';
const retiredStatus = 'The author-test preview owner changed.';
const fullStatus = 'Author-test action history is full. Open a fresh preview to record more actions.';
const sessions = new WeakMap<Engine, ReturnType<typeof createSession>>();

export function getAuthorTestSession(engine: Engine, limits: Limits = defaultLimits) {
    let session = sessions.get(engine);
    if (!session) {
        session = createSession(engine, limits);
        sessions.set(engine, session);
    }
    return session;
}

export function hasAuthorTestOverrides(engine: Engine): boolean {
    const snapshot = sessions.get(engine)?.getSnapshot();
    return !!snapshot && (snapshot.enabled || snapshot.modified);
}

function createSession(engine: Engine, { actions: maxActions, bytes: maxBytes }: Limits) {
    if (!Number.isSafeInteger(maxActions) || maxActions < 1 || maxActions > defaultLimits.actions
        || !Number.isSafeInteger(maxBytes) || maxBytes < 2 || maxBytes > defaultLimits.bytes) throw new Error('Invalid author-test limits.');
    const { flow, scenes, stateManager: state } = engine;
    const readProject = useProjectStore.getState;
    const readBridge = useEngineBridgeStore.getState;
    const projectFields = captureReadFields(readProject(), ['projectGeneration', 'projectPath']);
    const engineFields = captureReadFields(engine, ['events', 'flow', 'scenes', 'stateManager']);
    const listeners = new Set<() => void>();
    let actions: readonly AuthorTestAction[] = Object.freeze([]);
    let retainedBytes = 2;
    let mode: Mode | undefined;
    let epoch = 0;
    let operation = 0;
    let retired = false;
    let disposed = false;
    let forcing = false;
    let lastRun: { run: Run; valid: () => boolean } | undefined;
    let snapshot: AuthorTestSnapshot = Object.freeze({ actions, enabled: false, modified: false, retired: false, status: disabledStatus });

    const ownsHost = () => !retired && engineCurrent(engine) && engineFields(engine) && flowCurrent(flow) && sceneCurrent(scenes) && stateCurrent(state)
        && readBridge().engine === engine && projectFields(readProject());
    const current = (entry: Mode) => mode === entry && ownsHost() && entry.validRun() && entry.batch.current() && mode === entry;
    const publish = (status: string, shownChoice?: NativeShownChoice) => {
        const enabled = !!mode;
        if (snapshot.actions === actions && snapshot.enabled === enabled && snapshot.retired === retired
            && snapshot.status === status && snapshot.shownChoice === shownChoice) return;
        snapshot = Object.freeze({ actions, enabled, modified: actions.length > 0, retired, shownChoice, status });
        for (const listener of listeners) {
            try { listener(); } catch { /* A subscriber cannot change the outcome of a committed action. */ }
        }
    };
    const retireMode = () => {
        epoch++;
        operation++;
        const entry = mode;
        mode = undefined;
        entry?.batch.dispose();
    };
    const disable = () => { if (!retired) { retireMode(); publish(disabledStatus); } };
    const changeHost = (observed = true) => {
        if (retired || (observed && ownsHost())) return;
        retired = true;
        retireMode();
        unsubscribeProject();
        unsubscribeBridge();
        publish(retiredStatus);
    };
    const unsubscribeProject = useProjectStore.subscribe((project, previous) => { changeHost(projectFields(project) && projectFields(previous)); });
    const unsubscribeBridge = useEngineBridgeStore.subscribe((bridge, previous) => { changeHost(bridge.engine === engine && previous.engine === engine); });
    const disposal: { unregister?: () => void } = {};
    const dispose = () => {
        if (disposed) return;
        disposed = true;
        retired = true;
        retireMode();
        unsubscribeProject();
        unsubscribeBridge();
        disposal.unregister?.();
        publish('Author-test session closed.');
        listeners.clear();
    };
    disposal.unregister = registerEngineDisposal(engine, dispose);
    changeHost();

    const show = () => mode && !forcing ? captureNativeShownChoice(flow) : undefined;
    const refresh = () => {
        const entry = mode;
        if (entry && !current(entry)) {
            changeHost();
            if (mode === entry) { retireMode(); publish(changedStatus); }
        } else publish(snapshot.status, show());
        return snapshot;
    };
    const enable = () => {
        if (forcing || retired) return false;
        retireMode();
        const request = epoch;
        let batch: DebugSourceBindings | undefined;
        try {
            if (!ownsHost() || !flow.isStarted || (flow.isRestoringPresentation && !captureNativeShownChoice(flow))) return false;
            const valid = captureNativeExecutionRunLifetime(flow);
            if (!valid) return false;
            const owns = () => request === epoch && ownsHost() && valid();
            batch = captureDebugSourceBindings(engine, owns);
            if (batch.status !== 'ready' || !batch.verify() || !owns()) return false;
            if (!lastRun?.valid()) {
                const generation = Object.getOwnPropertyDescriptor(flow, 'executionGeneration')?.value as unknown;
                if (typeof generation !== 'number' || !Number.isSafeInteger(generation)) return false;
                lastRun = { run: Object.freeze({ generation, id: (lastRun?.run.id ?? 0) + 1 }), valid };
            }
            mode = { batch, run: lastRun.run, validRun: valid };
            batch = undefined;
            publish('Author-test mode enabled. Actions are recorded for this preview session.', show());
            return true;
        } catch { return false; }
        finally {
            batch?.dispose();
            if (request === epoch && !mode) publish('Author-test mode needs running preview playback with verified project source.');
        }
    };

    const boundary = (entry: Mode, execution?: ExecutionContext): ActionBoundary => {
        const project = readProject();
        const backing = execution ? describeNarrativeBacking(execution, project, readBridge().previewSourceFile) : undefined;
        return {
            execution, run: entry.run, sequence: actions.length + 1,
            source: { backing, projectGeneration: project.projectGeneration, projectPath: project.projectPath!, treeRevision: project.treeRevision },
        };
    };
    const reserve = (action: AuthorTestAction) => {
        if (actions.length >= maxActions) throw new AuthorTestInputError(fullStatus);
        const captured = captureAuthorTestAction(action);
        const bytes = retainedBytes + captured.bytes + (actions.length > 0 ? 1 : 0);
        if (bytes > maxBytes) throw new AuthorTestInputError(fullStatus);
        return { bytes, data: captured.data };
    };
    const record = (action: AuthorTestAction, bytes: number) => {
        actions = Object.freeze([...actions, action]);
        retainedBytes = bytes;
    };
    const report = (error: unknown, fallback: string) => {
        let status = fallback;
        try {
            if (error instanceof AuthorTestInputError) {
                const message = Object.getOwnPropertyDescriptor(error, 'message')?.value as unknown;
                if (typeof message === 'string') status = message.slice(0, 512);
            }
        } catch { /* Refusal metadata may be user-owned. */ }
        return status;
    };

    const edit = (key: string, value: unknown, remove: boolean) => {
        const entry = mode;
        if (forcing || !entry) return false;
        const request = ++operation;
        if (!current(entry)) { refresh(); return false; }
        const execution = flow.currentPresentationContext;
        const navigation = nativeNavigation.call(scenes as SceneManager);
        const owns = () => request === operation && current(entry) && request === operation && flow.currentPresentationContext === execution
            && nativeNavigation.call(scenes as SceneManager) === navigation;
        try {
            validateAuthorTestKey(key);
            const after = remove ? { present: false as const } : makeAuthorTestValue(value);
            if (!owns() || !entry.batch.verify() || !owns()) { refresh(); return false; }
            const variables = state.state;
            const descriptor = Object.getOwnPropertyDescriptor(variables, key);
            const before = captureAuthorTestValue(descriptor);
            const action = reserve({ ...boundary(entry, execution), after, before, key, kind: 'variable' });
            if (!owns() || state.state !== variables || !sameDataProperty(descriptor, Object.getOwnPropertyDescriptor(variables, key))) {
                refresh();
                return false;
            }
            nativeSet.call(state as StateManager, key, after.present ? after.value : undefined);
            record(action.data, action.bytes);
        } catch (error) {
            const status = report(error, 'The variable override was refused.');
            if (request === operation && current(entry)) publish(status, show());
            else refresh();
            return false;
        }
        publish(remove ? `Removed narrative variable ${key}.` : `Overrode narrative variable ${key}.`, show());
        return true;
    };

    const forceChoice = (choice: NativeShownChoice, option: NativeShownChoiceOption) => {
        const entry = mode;
        if (forcing || !entry) return false;
        const request = ++operation;
        if (!current(entry)) { refresh(); return false; }
        const shown = captureNativeShownChoice(flow);
        if (!shown || shown !== choice || !shown.options.includes(option)) { refresh(); return false; }
        forcing = true;
        let status = 'The shown choice is no longer available.';
        let recorded = false;
        try {
            const owns = () => request === operation && current(entry) && entry.batch.verify() && current(entry) && request === operation;
            if (!owns()) { status = changedStatus; return false; }
            // Reserve for the longest outcome, stage and stop flag before confirmation can run callbacks.
            const pending = reserve({ ...boundary(entry, shown.execution), execution: shown.execution, kind: 'choice', option,
                outcome: 'selected', stage: 'before-confirm', stopped: false });
            const result = chooseNativeShownChoiceOption(option, flow, owns);
            if (!result || pending.data.kind !== 'choice') return false;
            const { outcome, stage, stopped } = result;
            const bytes = pending.bytes - ('selected'.length - outcome.length) - ('before-confirm'.length - stage.length) - (stopped ? 1 : 0);
            record(Object.freeze({ ...pending.data, outcome, stage, stopped }), bytes);
            recorded = true;
            status = outcome === 'selected' ? 'Forced the selected choice in preview.' : `Force choice aborted during ${stage} after confirmation began.`;
            return true;
        } catch (error) {
            status = report(error, 'The forced choice was refused.');
            return false;
        } finally {
            forcing = false;
            const publishRefusal = request === operation;
            if (mode === entry && !current(entry)) {
                retireMode();
                if (!recorded) status = changedStatus;
            }
            if (recorded || publishRefusal) publish(status, show());
        }
    };

    return {
        disable,
        dispose,
        enable,
        forceChoice,
        getSnapshot: () => snapshot,
        refresh,
        removeVariable: (key: string) => edit(key, undefined, true),
        setVariable: (key: string, value: unknown) => edit(key, value, false),
        subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    };
}

function sameDataProperty(before: PropertyDescriptor | undefined, after: PropertyDescriptor | undefined): boolean {
    return before && after ? Object.hasOwn(after, 'value') && Object.is(before.value, after.value)
        && before.configurable === after.configurable && before.enumerable === after.enumerable && before.writable === after.writable : before === after;
}
