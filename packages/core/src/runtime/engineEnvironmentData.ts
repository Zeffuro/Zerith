type Branch = { entries: readonly (readonly [string, Snapshot])[]; kind: 'array' | 'object'; length?: number; prototype: null | object };
type Budget = { bytes: number; nodes: number };
type Leaf = { kind: 'value'; value: unknown };
type Snapshot = Branch | Leaf;
const maximumBytes = 32 * 1024 * 1024;
const maximumNodes = 500_000;
const shortEscapes: ReadonlySet<number> = new Set([10, 12, 13, 34, 8, 9, 92]);

export function captureEngineEnvironmentData(engine: object): () => boolean {
    const config = Object.getOwnPropertyDescriptor(engine, 'config'), manifest = Object.getOwnPropertyDescriptor(engine, 'manifest');
    if (!manifest || !Object.hasOwn(manifest, 'value') || (config && !Object.hasOwn(config, 'value'))) throw new Error('Engine environment requires own data properties.');
    if (config?.value !== undefined && (!config.value || typeof config.value !== 'object' || Array.isArray(config.value))) throw new TypeError('Engine configuration requires a plain object.');
    const budget = { bytes: 0, nodes: 0 };
    const manifestData = snapshot(manifest.value, false, budget, new Set(), 0);
    const configData = snapshot(config?.value, true, budget, new Set(), 0);
    return () => {
        try {
            const currentConfig = Object.getOwnPropertyDescriptor(engine, 'config'), currentManifest = Object.getOwnPropertyDescriptor(engine, 'manifest');
            const work = { nodes: 0 };
            return !!currentManifest && Object.hasOwn(currentManifest, 'value') && currentManifest.value === manifest.value
                && (!!currentConfig === !!config) && (!config || (Object.hasOwn(currentConfig!, 'value') && currentConfig!.value === config.value))
                && same(manifestData, currentManifest.value, work, 0) && same(configData, currentConfig?.value, work, 0);
        } catch { return false; }
    };
}

function same(expected: Snapshot, actual: unknown, work: { nodes: number }, depth: number): boolean {
    if (++work.nodes > maximumNodes || depth > 64) return false;
    if (expected.kind === 'value') return expected.value === actual;
    if (!actual || typeof actual !== 'object' || Object.getPrototypeOf(actual) !== expected.prototype || Array.isArray(actual) !== (expected.kind === 'array')) return false;
    const keys = Reflect.ownKeys(actual);
    if (keys.length > maximumNodes - work.nodes || keys.length !== expected.entries.length + (expected.kind === 'array' ? 1 : 0)
        || (expected.kind === 'array' && Object.getOwnPropertyDescriptor(actual, 'length')?.value !== expected.length)) return false;
    return expected.entries.every(([key, value]) => {
        const descriptor = Object.getOwnPropertyDescriptor(actual, key);
        return !!descriptor && Object.hasOwn(descriptor, 'value') && descriptor.enumerable && same(value, descriptor.value, work, depth + 1);
    });
}

function snapshot(value: unknown, config: boolean, budget: Budget, active: Set<object>, depth: number, storage = false): Snapshot {
    if (++budget.nodes > maximumNodes || depth > 64) throw new Error('Engine environment exceeds structural limits.');
    if (storage) { spend(budget, 16); return { kind: 'value', value }; }
    if (typeof value === 'string') { spend(budget, stringBytes(value, maximumBytes - budget.bytes)); return { kind: 'value', value }; }
    if (value === null || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value)) || (value === undefined && (config || depth > 0)) || (config && typeof value === 'function')) {
        spend(budget, typeof value === 'function' ? 16 : String(value).length); return { kind: 'value', value };
    }
    if (!value || typeof value !== 'object' || active.has(value)) throw new TypeError('Engine environment must contain finite acyclic data.');
    const array = Array.isArray(value), prototype = Object.getPrototypeOf(value) as null | object;
    if (array ? prototype !== Array.prototype : (prototype !== Object.prototype && prototype !== null)) throw new TypeError('Engine configuration requires plain data outside storage.');
    const keys = Reflect.ownKeys(value), length = array ? Object.getOwnPropertyDescriptor(value, 'length')?.value as number : undefined;
    if (keys.length > maximumNodes - budget.nodes || (array && (!Number.isSafeInteger(length) || length! < 0 || length! > maximumNodes))) throw new Error('Engine environment exceeds structural limits.');
    spend(budget, 2); active.add(value);
    const entries: [string, Snapshot][] = [];
    for (const key of keys) {
        if (array && key === 'length') continue;
        if (typeof key !== 'string') throw new TypeError('Engine environment cannot contain symbol keys.');
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (!descriptor || !Object.hasOwn(descriptor, 'value') || !descriptor.enumerable) throw new TypeError('Engine environment requires enumerable own data.');
        if (array && (!/^(?:0|[1-9]\d*)$/u.test(key) || Number(key) >= length!)) throw new TypeError('Engine environment arrays require indexed data.');
        if (array && !config && descriptor.value === undefined) throw new TypeError('Engine manifest arrays require finite JSON values.');
        spend(budget, (array ? 0 : stringBytes(key, maximumBytes - budget.bytes) + 1) + (entries.length > 0 ? 1 : 0));
        entries.push([key, snapshot(descriptor.value, config, budget, active, depth + 1, config && depth === 0 && key === 'storage')]);
    }
    if (array && entries.length !== length) throw new TypeError('Engine environment arrays cannot contain holes.');
    active.delete(value);
    return { entries, kind: array ? 'array' : 'object', ...(array ? { length } : {}), prototype };
}

function spend(budget: Budget, bytes: number): void { budget.bytes += bytes; if (budget.bytes > maximumBytes) throw new Error('Engine environment exceeds its byte budget.'); }

function stringBytes(value: string, remaining: number): number {
    if (value.length + 2 > remaining) throw new Error('Engine environment exceeds its byte budget.');
    let bytes = 2;
    for (let index = 0; index < value.length; index++) {
        const code = value.codePointAt(index)!;
        if (code > 0xFF_FF) { bytes += 4; index++; }
        else if (shortEscapes.has(code)) bytes += 2;
        else if (code < 32 || (code >= 0xD8_00 && code <= 0xDF_FF)) bytes += 6;
        else bytes += code < 128 ? 1 : (code < 2048 ? 2 : 3);
        if (bytes > remaining) throw new Error('Engine environment exceeds its byte budget.');
    }
    return bytes;
}
