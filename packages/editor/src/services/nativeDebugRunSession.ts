import type { Engine, ExecutionContext } from '@zeffuro/zerith-core';

import { EventBus, FlowManager, holdNativeExecutionEntry, isNativeExecutionEntryHoldCurrent, registerEngineDisposal } from '@zeffuro/zerith-core';

import { createDebugRunSession } from './debugRunSession';

type Listener = (execution: ExecutionContext) => void;
type Subscription = (this: object, event: 'flow:execution', listener: Listener) => void;
const nativeStop = Reflect.get(FlowManager.prototype, 'stop');
const nativeQuiet = Reflect.getOwnPropertyDescriptor(FlowManager.prototype, 'isRestoringPresentation')!.get!;
const nativeOff: Subscription = Reflect.get(EventBus.prototype, 'off');

export function createNativeDebugRunSession(engine: Pick<Engine, 'events' | 'flow'>, owns: () => boolean) {
    const events = objectValue(own(engine, 'events')), flow = objectValue(own(engine, 'flow'));
    const off = events && subscription(events, 'off'), on = events && subscription(events, 'on');
    let disposed = false, failed = !flow || !events || !on || !off;
    let unregister: (() => void) | undefined;
    const matches = () => {
        try { return !disposed && !failed && own(engine, 'destroyed') === false && !!flow
            && Object.getPrototypeOf(flow) === FlowManager.prototype && own(engine, 'flow') === flow && own(engine, 'events') === events; }
        catch { return false; }
    };
    const dispose = () => {
        if (disposed) return;
        disposed = true;
        const remove = unregister; unregister = undefined;
        try { remove?.(); } finally { kernel.dispose(); }
    };
    const kernel = createDebugRunSession({
        acquire: execution => flow ? holdNativeExecutionEntry(flow, execution) : undefined,
        current: (hold, execution) => !!flow && isNativeExecutionEntryHoldCurrent(hold, flow, execution),
        owns: () => {
            if (!matches()) return false;
            try { return owns() && matches(); } catch { return false; }
        },
        stop: (hold, execution) => {
            if (flow && isNativeExecutionEntryHoldCurrent(hold, flow, execution)) nativeStop.call(flow);
        },
        subscribe: listener => {
            if (!events || !on || !off) return () => {};
            let active = true;
            const receive: Listener = execution => {
                if (!active || disposed) return;
                try { if (flow && Object.getPrototypeOf(flow) === FlowManager.prototype && nativeQuiet.call(flow)) return; }
                catch { return; }
                listener(execution);
            };
            const remove = () => {
                if (!active) return;
                active = false;
                try { off.call(events, 'flow:execution', receive); }
                finally {
                    if (Object.getPrototypeOf(events) === EventBus.prototype) nativeOff.call(events, 'flow:execution', receive);
                }
            };
            try { on.call(events, 'flow:execution', receive); }
            catch { failed = true; try { remove(); } catch { /* The callback is already inert. */ } }
            return () => { try { remove(); } catch { /* The callback is already inert. */ } };
        },
    });
    // Closed engines invoke registration cleanup synchronously.
    try {
        const remove = registerEngineDisposal(engine, dispose);
        if (disposed) remove(); else unregister = remove;
    } catch { dispose(); }
    return { ...kernel, dispose };
}

function objectValue(value: unknown): object | undefined { return value && typeof value === 'object' ? value : undefined; }
function own(target: object, key: string): unknown {
    try { const descriptor = Object.getOwnPropertyDescriptor(target, key); return descriptor && Object.hasOwn(descriptor, 'value') ? descriptor.value : undefined; }
    catch { return; }
}
function subscription(target: object, key: string): Subscription | undefined {
    let current: null | object = target;
    try {
        for (let depth = 0; current && depth < 16; depth++) {
            const descriptor = Object.getOwnPropertyDescriptor(current, key);
            if (descriptor) return Object.hasOwn(descriptor, 'value') && typeof descriptor.value === 'function' ? descriptor.value as Subscription : undefined;
            current = Reflect.getPrototypeOf(current);
        }
    } catch { return; }
}
