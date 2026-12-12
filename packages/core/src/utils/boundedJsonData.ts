import type { Serializable } from '../types/Serializable';

const shortEscapes: ReadonlySet<number> = new Set([10, 12, 13, 34, 8, 9, 92]);
// eslint-disable-next-line no-control-regex -- JSON escapes these control characters.
const escapedOrNonAscii = /[\u0000-\u001F"\\\u0080-\uFFFF]/;
const findEscape = escapedOrNonAscii.exec.bind(escapedOrNonAscii);
const defineSnapshotProperty = Object.defineProperty;
const freezeSnapshot = Object.freeze;

export type BoundedJsonLimits = { bytes?: number; depth?: number; nodes?: number; omitUndefined?: boolean };

export function cloneBoundedJsonData(value: unknown, limits: BoundedJsonLimits = {}): Serializable {
    return snapshotBoundedJsonData(value, limits).data;
}

// The caller owns the graph and has established plain objects and dense arrays.
export function measureBoundedOwnedJsonData(value: unknown, limits: Omit<BoundedJsonLimits, 'omitUndefined'> = {}): { logicalBytes: number; nodes: number } {
    const budget = jsonBudget(limits);
    const measure = (entry: unknown, depth: number): void => {
        budget.visit(depth);
        if (entry === null) { budget.spend(4); return; }
        if (typeof entry === 'boolean') { budget.spend(entry ? 4 : 5); return; }
        if (typeof entry === 'string') { budget.spend(budget.stringBytes(entry)); return; }
        if (typeof entry === 'number' && Number.isFinite(entry)) { budget.spend(String(entry).length); return; }
        if (typeof entry !== 'object' || !entry) throw new TypeError('Snapshot data must contain finite, acyclic JSON values.');
        budget.spend(2);
        if (Array.isArray(entry)) {
            // eslint-disable-next-line unicorn/no-for-loop -- Avoid ambient iterators.
            for (let index = 0; index < entry.length; index++) {
                if (index) budget.spend(1);
                measure(entry[index], depth + 1);
            }
        } else {
            const keys = Object.keys(entry);
            const values = entry as Record<string, unknown>;
            // eslint-disable-next-line unicorn/no-for-loop -- Avoid ambient iterators.
            for (let index = 0; index < keys.length; index++) {
                const key = keys[index];
                budget.spend(budget.stringBytes(key) + (index ? 2 : 1));
                measure(values[key], depth + 1);
            }
        }
    };
    measure(value, 0);
    return budget.totals();
}

export function snapshotBoundedJsonData(value: unknown, limits: BoundedJsonLimits = {}): { data: Serializable; logicalBytes: number; nodes: number } {
    return snapshot(value, limits, false);
}

export function snapshotFrozenBoundedJsonData(value: unknown, limits: BoundedJsonLimits): Serializable {
    return snapshot(value, limits, true).data;
}

function jsonBudget(limits: BoundedJsonLimits) {
    const maxBytes = limits.bytes ?? 1024 * 1024;
    const maxNodes = limits.nodes ?? 100_000;
    const maxDepth = limits.depth ?? 64;
    if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0 || maxBytes > 64 * 1024 * 1024 || !Number.isSafeInteger(maxNodes)
        || maxNodes <= 0 || maxNodes > 1_000_000 || !Number.isSafeInteger(maxDepth) || maxDepth < 0 || maxDepth > 128) throw new TypeError('Invalid JSON snapshot limits.');
    let nodes = 0;
    let bytesUsed = 0;
    const visit = (depth: number) => { if (++nodes > maxNodes || depth > maxDepth) throw new Error('JSON data exceeds snapshot limits.'); };
    const spend = (bytes: number) => { bytesUsed += bytes; if (bytesUsed > maxBytes) throw new Error('JSON data exceeds the snapshot byte budget.'); };
    const stringBytes = (value: string) => {
        if (value.length + 2 > maxBytes - bytesUsed) throw new Error('JSON data exceeds the snapshot byte budget.');
        if (!findEscape(value)) return value.length + 2;
        let bytes = 2;
        for (let index = 0; index < value.length; index++) {
            const code = value.codePointAt(index)!;
            if (code > 0xFF_FF) { bytes += 4; index++; }
            else if (shortEscapes.has(code)) bytes += 2;
            else if (code < 32) bytes += 6;
            else if (code >= 0xD8_00 && code <= 0xDF_FF) bytes += 6;
            else bytes += code < 128 ? 1 : (code < 2048 ? 2 : 3);
        }
        return bytes;
    };
    return { spend, stringBytes, totals: () => ({ logicalBytes: bytesUsed, nodes }), visit };
}

function snapshot(value: unknown, limits: BoundedJsonLimits, freeze: boolean): { data: Serializable; logicalBytes: number; nodes: number } {
    const budget = jsonBudget(limits);
    const active = new Set<object>();
    const clone = (entry: unknown, depth: number): Serializable => {
        budget.visit(depth);
        if (entry === null || typeof entry === 'boolean') { budget.spend(entry === null ? 4 : String(entry).length); return entry; }
        if (typeof entry === 'string') { budget.spend(budget.stringBytes(entry)); return entry; }
        if (typeof entry === 'number' && Number.isFinite(entry)) { budget.spend(String(entry).length); return entry; }
        if (typeof entry !== 'object' || !entry || active.has(entry)) throw new TypeError('Snapshot data must contain finite, acyclic JSON values.');
        const array = Array.isArray(entry);
        if (!array && Object.getPrototypeOf(entry) !== null && Object.getPrototypeOf(entry) !== Object.prototype) throw new TypeError('Snapshot data must contain plain objects.');
        budget.spend(2);
        active.add(entry);
        const copy: Record<string, Serializable> | Serializable[] = array ? [] : {};
        const keys = Reflect.ownKeys(entry);
        let elements = 0;
        for (const key of keys) {
            if (array && key === 'length') continue;
            if (typeof key !== 'string') throw new TypeError('Snapshot data cannot contain symbol keys.');
            const descriptor = Object.getOwnPropertyDescriptor(entry, key);
            if (!descriptor || !Object.hasOwn(descriptor, 'value') || !descriptor.enumerable) throw new TypeError('Snapshot data requires enumerable own data properties.');
            if (!array && limits.omitUndefined && descriptor.value === undefined) continue;
            if (array && (!/^(?:0|[1-9]\d*)$/u.test(key) || Number(key) >= entry.length)) throw new TypeError('Snapshot arrays cannot contain named properties.');
            budget.spend((array ? 0 : budget.stringBytes(key) + 1) + (elements > 0 ? 1 : 0));
            (freeze ? defineSnapshotProperty : Object.defineProperty)(copy, key, { configurable: true, enumerable: true, value: clone(descriptor.value, depth + 1), writable: true });
            elements++;
        }
        if (array && elements !== entry.length) throw new TypeError('Snapshot arrays cannot contain holes.');
        active.delete(entry);
        if (freeze) freezeSnapshot(copy);
        return copy;
    };
    const data = clone(value, 0);
    return { data, ...budget.totals() };
}
