export function authoringRecord(input: unknown): input is Record<string, unknown> {
    return input !== null && typeof input === 'object' && !Array.isArray(input);
}

export function combineAuthoringFields(original: Record<string, unknown>, parsed: Record<string, unknown>): Record<string, unknown> {
    return Object.fromEntries([...Object.entries(original), ...Object.entries(parsed)]);
}
export function copyAuthoringData(input: unknown): unknown {
    const copies = new Map<object, object>();
    const work: { source: object; target: object }[] = [];
    const copy = (value: unknown): unknown => {
        if (value === null || typeof value !== 'object') return value;
        const prototype = Object.getPrototypeOf(value) as unknown;
        if (prototype !== Object.prototype && prototype !== Array.prototype && prototype !== null) return value;
        const existing = copies.get(value);
        if (existing) return existing;
        const target: object = Array.isArray(value) ? [] : Object.create(prototype) as object;
        if (Array.isArray(value)) Object.defineProperty(target, 'length', { value: value.length });
        copies.set(value, target);
        work.push({ source: value, target });
        return target;
    };
    const output = copy(input);
    while (work.length > 0) {
        const { source, target } = work.pop()!;
        for (const key of Reflect.ownKeys(source)) {
            if (Array.isArray(source) && key === 'length') continue;
            const descriptor = Object.getOwnPropertyDescriptor(source, key)!;
            if (!Object.hasOwn(descriptor, 'value')) throw new TypeError('Authoring data cannot contain accessors.');
            Object.defineProperty(target, key, { ...descriptor, value: copy(descriptor.value) });
        }
    }
    return output;
}
export function ownAuthoringValue(input: unknown, key: string): unknown {
    return input !== null && typeof input === 'object' ? Object.getOwnPropertyDescriptor(input, key)?.value : undefined;
}
