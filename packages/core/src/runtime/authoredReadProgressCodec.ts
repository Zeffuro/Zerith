import { snapshotBoundedJsonData } from '../utils/boundedJsonData';
import { authoredReadKey, type AuthoredReadReference, normalizeAuthoredReadReference } from './authoredReadReference';

export const AUTHORED_READ_LIMITS = Object.freeze({ bytes: 4 * 1024 * 1024, depth: 4, entries: 100_000, nodes: 500_000 });
export const AUTHORED_READ_STORAGE_SUFFIX = ':authored-v2';

export function decodeAuthoredReadProgress(input: unknown): AuthoredReadReference[] {
    const value = snapshotBoundedJsonData(input, AUTHORED_READ_LIMITS).data;
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 2 || !Object.hasOwn(value, 'lines') || !Object.hasOwn(value, 'version')
        || value.version !== 2 || !Array.isArray(value.lines) || value.lines.length > AUTHORED_READ_LIMITS.entries) throw new TypeError('Unsupported authored read progress.');
    const seen = new Set<string>();
    return value.lines.map(entry => {
        if (!Array.isArray(entry) || entry.length !== 3) throw new TypeError('Invalid authored read tuple.');
        const reference = normalizeAuthoredReadReference({ lineId: entry[2], unit: { kind: entry[0], name: entry[1] } });
        if (!reference || reference.lineId !== entry[2]) throw new TypeError('Invalid authored read reference.');
        const key = authoredReadKey(reference);
        if (seen.has(key)) throw new TypeError('Duplicate authored read reference.');
        seen.add(key);
        return reference;
    });
}

export function parseAuthoredReadProgress(raw: string): AuthoredReadReference[] {
    if (typeof raw !== 'string' || raw.length > AUTHORED_READ_LIMITS.bytes) throw new TypeError('Authored read storage exceeds limits.');
    return decodeAuthoredReadProgress(JSON.parse(raw) as unknown);
}

export function readAuthoredStorageOverride(options: object, key: string): string | undefined {
    const descriptor = Object.getOwnPropertyDescriptor(options, key);
    if (!descriptor) return;
    if (!Object.hasOwn(descriptor, 'value') || (descriptor.value !== undefined && typeof descriptor.value !== 'string')) throw new TypeError('Authored storage scope requires own string data.');
    return descriptor.value as string | undefined;
}

export function resolveAuthoredReadStorageKey(legacyKey: string, override?: string): string {
    if (override === undefined) return legacyKey + AUTHORED_READ_STORAGE_SUFFIX;
    if (typeof override !== 'string' || override.length === 0 || override.length > 8192) throw new TypeError('Invalid authored read storage key.');
    return override;
}

export function serializeAuthoredReadProgress(input: readonly AuthoredReadReference[]): string {
    if (!Array.isArray(input) || input.length > AUTHORED_READ_LIMITS.entries) throw new TypeError('Authored read progress exceeds entry limits.');
    if (Reflect.ownKeys(input).length !== input.length + 1) throw new TypeError('Authored read arrays require dense own data.');
    const lines = Array.from({ length: input.length }, (_, index) => {
        const descriptor = Object.getOwnPropertyDescriptor(input, String(index));
        if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) throw new TypeError('Authored read arrays require own data.');
        const reference = normalizeAuthoredReadReference(descriptor.value);
        if (!reference) throw new TypeError('Invalid authored read reference.');
        return [reference.unit.kind, reference.unit.name, reference.lineId];
    });
    const data = { lines, version: 2 };
    decodeAuthoredReadProgress(data);
    return `{"lines":[${lines.map(tuple => `[${tuple.map(value => JSON.stringify(value)).join(',')}]`).join(',')}],"version":2}`;
}
