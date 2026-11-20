import type { BoundedJsonLimits } from '../utils/boundedJsonData';

import { cloneBoundedJsonData } from '../utils/boundedJsonData';

export const PRIMARY_NARRATIVE_LIMITS: BoundedJsonLimits = Object.freeze({ bytes: 32 * 1024 * 1024, depth: 64, nodes: 500_000, omitUndefined: true });

export function narrativeDataCurrent(expected: unknown, actual: unknown): boolean {
    let nodes = 0;
    const compare = (left: unknown, right: unknown, depth: number): boolean => {
        if (++nodes > 500_000 || depth > 64) return false;
        if (left === null || typeof left !== 'object') return left === right;
        if (!right || typeof right !== 'object' || Array.isArray(left) !== Array.isArray(right)) return false;
        const array = Array.isArray(right);
        if (!array && Object.getPrototypeOf(right) !== Object.prototype && Object.getPrototypeOf(right) !== null) return false;
        const keys = Reflect.ownKeys(right);
        if (keys.length > 500_000 - nodes || (array && Object.getOwnPropertyDescriptor(right, 'length')?.value !== (left as unknown[]).length)) return false;
        const actualEntries: [string, unknown][] = [];
        for (const key of keys) {
            if (array && key === 'length') continue;
            if (typeof key !== 'string') return false;
            const descriptor = Object.getOwnPropertyDescriptor(right, key);
            if (!descriptor || !Object.hasOwn(descriptor, 'value') || !descriptor.enumerable) return false;
            if (array || descriptor.value !== undefined) actualEntries.push([key, descriptor.value]);
        }
        const expectedKeys = Object.keys(left);
        return actualEntries.length === expectedKeys.length && actualEntries.every(([key, value]) => Object.hasOwn(left, key)
            && compare((left as Record<string, unknown>)[key], value, depth + 1));
    };
    try { return compare(expected, actual, 0); } catch { return false; }
}

export function ownNarrativeValue(value: object, key: string): unknown {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor && !Object.hasOwn(descriptor, 'value')) throw new TypeError('Narrative data cannot contain accessors.');
    return descriptor?.value;
}

export function setNarrativeValue(target: object, key: string, value: unknown): void { Object.defineProperty(target, key, { configurable: true, enumerable: true, value, writable: true }); }

export function snapshotNarrativeData<T>(value: T): T { return cloneBoundedJsonData(value, PRIMARY_NARRATIVE_LIMITS) as T; }
