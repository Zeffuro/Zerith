type AccessibleChoice = {
    current(): boolean;
    focus(index: number): void;
    labels: readonly string[];
    select(index: number): void;
};

const views = new WeakMap<object, AccessibleChoice>();
const listeners = new WeakMap<object, () => void>();

export function invalidateAccessibleChoice(flow: object): void {
    // DOM focus can dispatch events. Keep it outside choice execution and restore.
    const listener = listeners.get(flow);
    if (listener) queueMicrotask(listener);
}

export function observeAccessibleChoice(flow: object, listener: () => void): () => void {
    listeners.set(flow, listener);
    return () => { if (listeners.get(flow) === listener) listeners.delete(flow); };
}

export function readAccessibleChoice(handler: object): AccessibleChoice | undefined {
    const view = views.get(handler);
    return view?.current() ? view : undefined;
}

export function setAccessibleChoice(flow: object, handler: object, view?: AccessibleChoice, signal?: AbortSignal): void {
    if (view) {
        if (signal?.aborted) return;
        views.set(handler, view);
        signal?.addEventListener('abort', () => {
            if (views.get(handler) === view) setAccessibleChoice(flow, handler);
        }, { once: true });
    } else if (!views.delete(handler)) return;
    invalidateAccessibleChoice(flow);
}
