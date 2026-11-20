import type { ExecutionContext } from '../types';

export type PresentationDispatch = {
    readonly controller: AbortController;
    readonly flow: object;
    readonly handler: object;
    readonly scene: object;
    readonly type: string;
};
type DispatchIndex = WeakMap<object, Set<PresentationDispatch>>;

const signals = new WeakMap<ExecutionContext, AbortSignal>();
const byFlow: DispatchIndex = new WeakMap();
const byScene: DispatchIndex = new WeakMap();
const deferAbort = queueMicrotask;
const readDispatches = Reflect.get<DispatchIndex, 'get'>(byFlow, 'get');
const removeDispatches = Reflect.get<DispatchIndex, 'delete'>(byFlow, 'delete');
const forEachDispatch = Reflect.get(Set.prototype, 'forEach') as Set<PresentationDispatch>['forEach'];
const removeDispatch = Reflect.get(Set.prototype, 'delete') as Set<PresentationDispatch>['delete'];
const dispatchCount = Reflect.get(Object.getOwnPropertyDescriptor(Set.prototype, 'size')!, 'get') as (this: Set<PresentationDispatch>) => number;

export function beginPresentationExecution(flow: object, scene: object, handler: object, type: string, context: ExecutionContext, parent?: AbortSignal): PresentationDispatch {
    const controller = new AbortController();
    signals.set(context, parent ? AbortSignal.any([controller.signal, parent]) : controller.signal);
    const dispatch = { controller, flow, handler, scene, type };
    addDispatch(byFlow, flow, dispatch);
    addDispatch(byScene, scene, dispatch);
    return dispatch;
}

export function finishPresentationExecution(dispatch: PresentationDispatch): void {
    removeFrom(byFlow, dispatch.flow, dispatch);
    removeFrom(byScene, dispatch.scene, dispatch);
}

export function presentationExecutionSignal(context?: ExecutionContext): AbortSignal | undefined {
    return context && signals.get(context);
}

export function retireHandlerPresentationExecutions(flow: object, type: string, handler: object): void {
    const active = readDispatches.call(byFlow, flow);
    if (active) retire(active, false, { handler, type });
}

export function retirePresentationExecutions(flow: object, defer = false): void {
    const active = readDispatches.call(byFlow, flow);
    if (active) retire(active, defer);
}

export function retireScenePresentationExecutions(scene: object): void {
    const active = readDispatches.call(byScene, scene);
    if (active) retire(active, false);
}

export function waitForPresentationTask(task: Promise<void>, signal?: AbortSignal): Promise<void> {
    if (!signal) return task;
    let settle!: () => void;
    const cancelled = new Promise<void>(resolve => { settle = resolve; });
    if (signal.aborted) settle();
    else signal.addEventListener('abort', settle, { once: true });
    return Promise.race([task, cancelled]).finally(() => signal.removeEventListener('abort', settle));
}

function addDispatch(index: DispatchIndex, key: object, dispatch: PresentationDispatch): void {
    let active = readDispatches.call(index, key);
    if (!active) index.set(key, active = new Set());
    active.add(dispatch);
}

function removeFrom(index: DispatchIndex, key: object, dispatch: PresentationDispatch): void {
    const active = readDispatches.call(index, key);
    if (active && removeDispatch.call(active, dispatch) && dispatchCount.call(active) === 0) removeDispatches.call(index, key);
}

function retire(dispatches: Set<PresentationDispatch>, defer: boolean, only?: Pick<PresentationDispatch, 'handler' | 'type'>): void {
    const pending: AbortController[] = [];
    forEachDispatch.call(dispatches, dispatch => {
        if (only && (dispatch.handler !== only.handler || dispatch.type !== only.type)) return;
        finishPresentationExecution(dispatch);
        pending[pending.length] = dispatch.controller;
    });
    if (pending.length === 0) return;
    const abort = () => {
        for (const controller of pending) controller.abort();
    };
    if (defer) deferAbort(abort);
    else abort();
}
