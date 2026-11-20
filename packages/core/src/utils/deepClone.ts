export function deepClone<T>(value: T): T {
    if (typeof globalThis.structuredClone === 'function') {
        return globalThis.structuredClone(value);
    }

    return cloneFallback(value);
}

function cloneFallback<T>(value: T): T {
    if (value === null || typeof value !== 'object') {
        return value;
    }

    if (Array.isArray(value)) {
        const clonedArray: unknown[] = [];
        clonedArray.length = value.length;
        for (let index = 0; index < value.length; index++) {
            if (Object.hasOwn(value, index)) clonedArray[index] = cloneFallback(value[index]);
        }
        return clonedArray as T;
    }

    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
        Object.defineProperty(result, key, { configurable: true, enumerable: true, value: cloneFallback(item), writable: true });
    }

    return result as T;
}


