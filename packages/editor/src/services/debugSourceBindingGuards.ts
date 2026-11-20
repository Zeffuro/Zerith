export type DebugSourceGuard = () => boolean;

export function captureDebugGraph(root: unknown, storageOpaque = false): DebugSourceGuard {
    const active = new Set<object>(), guards: DebugSourceGuard[] = [], seen = new Set<object>();
    let characters = 0, fields = 0, nodes = 0;
    const visit = (value: unknown, depth: number): void => {
        if (++nodes > 1_000_000 || depth > 68) throw new Error('Source data exceeds the ownership inspection limit.');
        if (typeof value === 'string') { characters += value.length; if (characters > 16 * 1024 * 1024) throw new Error('Source strings exceed the ownership inspection limit.'); }
        if (!value || typeof value !== 'object') return;
        if (active.has(value)) throw new Error('Source data contains a cycle.');
        if (seen.has(value)) return;
        seen.add(value); active.add(value);
        const prototype = Object.getPrototypeOf(value) as null | object;
        if (prototype !== Object.prototype && prototype !== null && prototype !== Array.prototype) throw new Error('Source data requires plain own data.');
        const keys = Reflect.ownKeys(value);
        if ((fields += keys.length) > 1_000_000) throw new Error('Source data exceeds the ownership field limit.');
        const descriptors = keys.map(key => [key, Object.getOwnPropertyDescriptor(value, key)] as const);
        guards.push(() => Object.getPrototypeOf(value) === prototype && sameKeys(value, keys) && descriptors.every(([key, descriptor]) => sameDescriptor(Object.getOwnPropertyDescriptor(value, key), descriptor)));
        for (const [key, descriptor] of descriptors) {
            if (!descriptor || !Object.hasOwn(descriptor, 'value')) throw new Error('Source data cannot invoke accessors.');
            if (typeof key !== 'string') throw new Error('Source data cannot contain symbol fields.');
            if (Array.isArray(value) && key === 'length') continue;
            if (storageOpaque && depth === 0 && key === 'storage') continue;
            visit(descriptor.value, depth + 1);
        }
        active.delete(value);
    };
    visit(root, 0);
    return () => guards.every(guard => guard());
}

export function captureDebugMethod(owner: object, key: string): { current: DebugSourceGuard; value: (...arguments_: unknown[]) => unknown } {
    const prototype = Object.getPrototypeOf(owner) as object;
    if (Object.hasOwn(owner, key)) throw new Error('Native source methods cannot be shadowed.');
    const descriptor = Object.getOwnPropertyDescriptor(prototype, key);
    if (!descriptor || !Object.hasOwn(descriptor, 'value') || typeof descriptor.value !== 'function') throw new Error('Native source methods are unavailable.');
    return { current: () => !Object.hasOwn(owner, key) && Object.getPrototypeOf(owner) === prototype && sameDescriptor(Object.getOwnPropertyDescriptor(prototype, key), descriptor), value: descriptor.value as (...arguments_: unknown[]) => unknown };
}

export function captureDebugPrototype(prototype: object): (owner: object) => boolean {
    const keys = Reflect.ownKeys(prototype), descriptors = keys.map(key => [key, Object.getOwnPropertyDescriptor(prototype, key)] as const);
    return owner => Object.getPrototypeOf(owner) === prototype && sameKeys(prototype, keys)
        && descriptors.every(([key, descriptor]) => !Object.hasOwn(owner, key) && sameDescriptor(Object.getOwnPropertyDescriptor(prototype, key), descriptor));
}

export function captureDebugRawWitness(documents: object, tabs: readonly object[]): DebugSourceGuard {
    const guards: DebugSourceGuard[] = []; let fields = 0;
    const shape = (value: unknown): void => {
        if (!value || typeof value !== 'object') throw new Error('Raw source metadata is unavailable.');
        const keys = Reflect.ownKeys(value), prototype = Object.getPrototypeOf(value) as null | object;
        if ((fields += keys.length) > 200_000) throw new Error('Raw source metadata exceeds its inspection limit.');
        const descriptors = keys.map(key => [key, Object.getOwnPropertyDescriptor(value, key)] as const);
        if (descriptors.some(([, descriptor]) => !descriptor || !Object.hasOwn(descriptor, 'value'))) throw new Error('Raw source metadata requires own data.');
        guards.push(() => Object.getPrototypeOf(value) === prototype && sameKeys(value, keys) && descriptors.every(([key, descriptor]) => sameDescriptor(Object.getOwnPropertyDescriptor(value, key), descriptor)));
    };
    shape(documents); shape(tabs);
    for (const key of Object.keys(documents)) {
        const record = own(documents, key); shape(record);
        const result = own(record, 'result'); if (result) { shape(result); const scene = own(result, 'scene'); if (scene) shape(scene); }
    }
    for (let index = 0; index < tabs.length; index++) { const tab = own(tabs, String(index)); shape(tab); const draft = own(tab, 'jsonEditorDraft'); if (draft !== undefined) shape(draft); }
    return () => guards.every(guard => guard());
}
function own(value: unknown, key: string): unknown {
    return value && typeof value === 'object' ? Object.getOwnPropertyDescriptor(value, key)?.value : undefined;
}

function sameDescriptor(left: PropertyDescriptor | undefined, right: PropertyDescriptor | undefined): boolean {
    return !!left && !!right && left.value === right.value && left.get === right.get && left.set === right.set && left.writable === right.writable && left.configurable === right.configurable && left.enumerable === right.enumerable;
}

function sameKeys(value: object, keys: readonly PropertyKey[]): boolean {
    const current = Reflect.ownKeys(value); return current.length === keys.length && current.every((key, index) => key === keys[index]);
}
