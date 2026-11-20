import type { ScriptPath } from '../../utils/scriptPathUtilities';

export function getAtPath(value: unknown, path: ScriptPath): unknown {
    let current: unknown = value;
    for (const segment of path) {
        if (!current || typeof current !== 'object') return undefined;
        if (typeof segment === 'number' && (!Array.isArray(current) || !Number.isSafeInteger(segment) || segment < 0 || segment >= current.length)) return undefined;
        const descriptor = Object.getOwnPropertyDescriptor(current, segment);
        if (!descriptor || !Object.hasOwn(descriptor, 'value')) return undefined;
        current = descriptor.value as unknown;
    }
    return current;
}

export function setAtPath(target: unknown, path: ScriptPath, value: unknown): boolean {
    if (path.length === 0) return false;

    let current: unknown = target;
    for (const [index, segment] of path.entries()) {
        const isLast = index === path.length - 1;
        if (!current || typeof current !== 'object') return false;
        if (typeof segment === 'number') {
            if (!Array.isArray(current) || !Number.isSafeInteger(segment) || segment < 0 || segment >= current.length) return false;
        } else if (Array.isArray(current)) return false;
        const descriptor = Object.getOwnPropertyDescriptor(current, segment);
        if (!descriptor || !Object.hasOwn(descriptor, 'value')) return false;
        if (isLast) {
            if (!descriptor.writable) return false;
            Object.defineProperty(current, segment, { ...descriptor, value });
            return true;
        }
        current = descriptor.value as unknown;
    }

    return false;
}

