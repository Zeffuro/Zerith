export type AuthoredReadReference = Readonly<{ lineId: string; unit: Readonly<{ kind: 'macro' | 'scene'; name: string }> }>;

export function authoredReadKey(reference: AuthoredReadReference): string {
    const value = normalizeAuthoredReadReference(reference);
    if (!value) throw new TypeError('Invalid authored read key.');
    return `[${JSON.stringify(value.unit.kind)},${JSON.stringify(value.unit.name)},${JSON.stringify(value.lineId)}]`;
}

export function normalizeAuthoredReadReference(value: unknown): AuthoredReadReference | undefined {
    try {
        if (!record(value) || !keys(value, ['lineId', 'unit'])) return;
        const id = own(value, 'lineId'), unit = own(value, 'unit');
        if (typeof id !== 'string' || !record(unit) || !keys(unit, ['kind', 'name'])) return;
        const kind = own(unit, 'kind'), name = own(unit, 'name');
        const lineId = id.trim();
        if ((kind !== 'scene' && kind !== 'macro') || typeof name !== 'string' || name.length === 0 || name.length > 4096 || !lineId || lineId.length > 512) return;
        return Object.freeze({ lineId, unit: Object.freeze({ kind, name }) });
    } catch { return; }
}

function keys(value: object, expected: string[]): boolean {
    const keys = Reflect.ownKeys(value);
    return keys.length === expected.length && expected.every(key => Object.hasOwn(value, key));
}
function own(value: object, key: string): unknown {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) throw new TypeError('Authored read references require own data.');
    return descriptor.value;
}
function record(value: unknown): value is object {
    return !!value && typeof value === 'object' && !Array.isArray(value) && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}
