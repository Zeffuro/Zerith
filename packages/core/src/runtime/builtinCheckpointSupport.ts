import type { RegisteredCommandHandler } from '../interfaces/ICommandHandler';

import { captureJointFlowHandlers } from './jointRestoreRegistry';

const handlers = new WeakMap<object, () => boolean>();
const captures = new WeakMap<object, object>();
const mutable: Record<string, readonly string[]> = {
    background: ['destroyed', 'loadSequence', 'sprite'],
    bgm: ['controlRevision', 'destroyed', 'epoch', 'isPaused', 'pending', 'snapshotRevision'],
    choice: ['activeResolve', 'onChoose', 'onConfirm', 'onNavigate'],
    dialogue: ['activeAbortController', 'autoAdvanceDelay', 'autoAdvanceReady', 'autoAdvanceRevision', 'completedDialogue', 'lineVoice'],
    sfx: ['destroyed', 'epoch', 'lifetime', 'snapshotRevision'],
    sprite: ['destroyed'],
    transition: ['cancelFade', 'destroyed', 'epoch', 'fadeRect'],
    wait: ['activeResolve', 'activeWaitToken', 'destroyed', 'timeoutId'],
};

export function builtinCheckpointSupport(flow: object): string | undefined {
    for (const [type, handler] of captureJointFlowHandlers(flow)) {
        if (!handlers.get(handler)?.()) return `Checkpoint state is unavailable for handler '${type}'.`;
    }
}

export function captureBuiltinCheckpointSupport(flow: object): object {
    const reason = builtinCheckpointSupport(flow);
    if (reason) throw new Error(reason);
    const token = Object.freeze({}); captures.set(token, flow); return token;
}

export function isBuiltinCheckpointSupportCurrent(token: object): boolean {
    const flow = captures.get(token);
    try { return !!flow && builtinCheckpointSupport(flow) === undefined; } catch { return false; }
}

export function registerBuiltinCheckpointHandlers(entries: readonly RegisteredCommandHandler[]): void {
    for (const handler of entries) {
        if (handlers.has(handler)) throw new Error('Builtin checkpoint handler already exists.');
        const prototype = Object.getPrototypeOf(handler) as object;
        const keys = Reflect.ownKeys(handler);
        const prototypeKeys = Reflect.ownKeys(prototype);
        const prototypeDescriptors = prototypeKeys.map(key => [key, Object.getOwnPropertyDescriptor(prototype, key)!] as const);
        const ignored = Object.hasOwn(mutable, handler.type) ? mutable[handler.type] : [];
        const dependencies = keys.filter(key => typeof key !== 'string' || !ignored.includes(key)).map(key => [key, Object.getOwnPropertyDescriptor(handler, key)] as const);
        const bindings = [handler, prototype].flatMap(target => Reflect.ownKeys(target).flatMap(key => {
            const descriptor = Object.getOwnPropertyDescriptor(target, key);
            return typeof descriptor?.value === 'function' ? [{ key, target, value: descriptor.value as unknown }] : [];
        }));
        handlers.set(handler, () => Object.getPrototypeOf(handler) === prototype && Reflect.ownKeys(handler).length === keys.length && Reflect.ownKeys(prototype).length === prototypeKeys.length
            && prototypeDescriptors.every(([key, before]) => { const after = Object.getOwnPropertyDescriptor(prototype, key); return after && after.value === before.value && after.get === before.get && after.set === before.set; })
            && keys.every(key => Object.hasOwn(Object.getOwnPropertyDescriptor(handler, key) ?? {}, 'value')) && dependencies.every(([key, before]) => {
                const after = Object.getOwnPropertyDescriptor(handler, key);
                return after && Object.hasOwn(after, 'value') && after.value === before?.value;
            }) && bindings.every(({ key, target, value }) => Object.getOwnPropertyDescriptor(target, key)?.value === value
                && (target === handler || !Object.hasOwn(handler, key))));
    }
}
