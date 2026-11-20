import type { Serializable } from '@zeffuro/zerith-core';

export type AuthorTestValue = Readonly<{ present: false } | { present: true; value: Serializable }>;

const absent = Object.freeze({ present: false });
const valueLimits = { bytes: 32 * 1024, depth: 16, nodes: 4096, omitUndefined: false };
const actionLimits = { bytes: 160 * 1024, depth: 24, nodes: 12_288, omitUndefined: true };
const utf8 = new TextEncoder();

export class AuthorTestInputError extends Error {}

export function captureAuthorTestAction<T>(action: T): { bytes: number; data: Readonly<T> } {
    const { bytes, data } = snapshot(action, actionLimits);
    return { bytes, data: data as unknown as Readonly<T> };
}

export function captureAuthorTestValue(descriptor: PropertyDescriptor | undefined): AuthorTestValue {
    if (!descriptor) return absent;
    if (!Object.hasOwn(descriptor, 'value')) throw new AuthorTestInputError('The current variable value is unavailable.');
    return makeAuthorTestValue(descriptor.value);
}

export function makeAuthorTestValue(value: unknown): AuthorTestValue {
    return Object.freeze({ present: true, value: snapshot(value, valueLimits).data });
}

export function validateAuthorTestKey(key: string): void {
    if (typeof key !== 'string' || key.length === 0 || key.length > 256) throw new AuthorTestInputError('Use a variable key between 1 and 256 characters.');
}

function snapshot(value: unknown, limits: typeof valueLimits): { bytes: number; data: Serializable } {
    const active = new Set<object>();
    let bytes = 0;
    let nodes = 0;
    const spend = (size: number) => {
        bytes += size;
        if (bytes > limits.bytes) throw new AuthorTestInputError('Author-test JSON exceeds the byte limit.');
    };
    const spendString = (value: string) => {
        if (value.length + 2 > limits.bytes - bytes) throw new AuthorTestInputError('Author-test JSON exceeds the byte limit.');
        spend(utf8.encode(JSON.stringify(value)).length);
    };

    const clone = (input: unknown, depth: number): Serializable => {
        if (++nodes > limits.nodes || depth > limits.depth) throw new AuthorTestInputError('Author-test JSON exceeds the nesting or item limit.');
        if (typeof input === 'string') { spendString(input); return input; }
        if (input === null || typeof input === 'boolean' || (typeof input === 'number' && Number.isFinite(input))) {
            spend(String(input).length);
            return input;
        }
        if (!input || typeof input !== 'object' || active.has(input)) throw new AuthorTestInputError('Use finite, acyclic JSON for author-test values.');
        const array = Array.isArray(input);
        const prototype: unknown = Object.getPrototypeOf(input);
        if (array ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null) {
            throw new AuthorTestInputError('Author-test JSON requires plain objects and arrays.');
        }
        const length: unknown = array ? Object.getOwnPropertyDescriptor(input, 'length')?.value : undefined;
        if (array && (typeof length !== 'number' || !Number.isSafeInteger(length) || length < 0 || length > limits.nodes - nodes)) {
            throw new AuthorTestInputError('Author-test JSON exceeds the item limit.');
        }
        const keys = Reflect.ownKeys(input);
        if (keys.length - (array ? 1 : 0) > limits.nodes - nodes || keys.length > limits.bytes - bytes) {
            throw new AuthorTestInputError('Author-test JSON exceeds the item limit.');
        }
        spend(2);
        active.add(input);
        const copy: Record<string, Serializable> | Serializable[] = array ? [] : {};
        let fields = 0;
        for (const key of keys) {
            if (array && key === 'length') continue;
            const descriptor = Object.getOwnPropertyDescriptor(input, key);
            if (typeof key !== 'string' || !descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) {
                throw new AuthorTestInputError('Author-test JSON requires enumerable own data properties.');
            }
            if (array && (!/^(?:0|[1-9]\d*)$/u.test(key) || Number(key) >= (length as number))) {
                throw new AuthorTestInputError('Author-test JSON arrays require indexed elements.');
            }
            if (!array && limits.omitUndefined && descriptor.value === undefined) continue;
            if (fields++ > 0) spend(1);
            if (!array) { spendString(key); spend(1); }
            Object.defineProperty(copy, key, { enumerable: true, value: clone(descriptor.value, depth + 1) });
        }
        if (array && fields !== length) throw new AuthorTestInputError('Author-test JSON arrays require every element.');
        active.delete(input);
        return Object.freeze(copy) as Serializable;
    };
    const data = clone(value, 0);
    return { bytes, data };
}
