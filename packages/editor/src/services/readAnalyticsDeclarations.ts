import type { ReadAnalyticsConfigParseResult } from '@zeffuro/zerith-core/schemas';

import { parseReadAnalyticsConfig } from '@zeffuro/zerith-core/schemas';

export function captureReadAnalyticsDeclarations(manifest?: object): { current: () => boolean; parsed: ReadAnalyticsConfigParseResult } {
    const field = manifest && Object.getOwnPropertyDescriptor(manifest, 'readAnalytics');
    const guards: (() => boolean)[] = [() => !manifest || same(Object.getOwnPropertyDescriptor(manifest, 'readAnalytics'), field)];
    const seen = new WeakSet<object>();
    let characters = 0, fields = 0, nodes = 0;
    const charge = (length: number) => {
        characters += length;
        if (characters > 1024 * 1024) throw new Error('Read declarations exceed the inspection size limit.');
    };
    const visit = (value: unknown, depth: number): void => {
        if (++nodes > 100_000 || depth > 8) throw new Error('Read declarations exceed the inspection depth or node limit.');
        if (typeof value === 'string') charge(value.length + 2);
        if (!value || typeof value !== 'object' || seen.has(value)) return;
        seen.add(value);
        const prototype = Object.getPrototypeOf(value) as null | object;
        const keys = Reflect.ownKeys(value);
        const array = Array.isArray(value);
        if ((fields += keys.length) > 200_000) throw new Error('Read declarations exceed the inspection field limit.');
        const descriptors = keys.map(key => [key, Object.getOwnPropertyDescriptor(value, key)] as const);
        guards.push(() => {
            const current = Reflect.ownKeys(value);
            return Object.getPrototypeOf(value) === prototype && current.length === keys.length && current.every((key, index) => key === keys[index])
                && descriptors.every(([key, before]) => same(Object.getOwnPropertyDescriptor(value, key), before));
        });
        for (const [key, descriptor] of descriptors) {
            if (array && key === 'length') continue;
            if (!array && typeof key === 'string') charge(key.length + 2);
            if (descriptor && Object.hasOwn(descriptor, 'value')) visit(descriptor.value, depth + 1);
        }
    };
    if (field && Object.hasOwn(field, 'value')) visit(field.value, 0);
    const parsed: ReadAnalyticsConfigParseResult = field && !Object.hasOwn(field, 'value')
        ? Object.freeze({ issues: Object.freeze(['Read declarations require an own data field.']), status: 'invalid' })
        : parseReadAnalyticsConfig(field?.value);
    let retired = false;
    return { current: () => {
        if (retired) return false;
        try { if (!guards.every(check => check())) retired = true; } catch { retired = true; }
        return !retired;
    }, parsed };
}

function same(after: PropertyDescriptor | undefined, before: PropertyDescriptor | undefined): boolean {
    if (!before || !after) return before === after;
    return after.value === before.value && after.get === before.get && after.set === before.set && after.writable === before.writable
        && after.enumerable === before.enumerable && after.configurable === before.configurable;
}
