import { isBoundedContinuationJson } from '../managers/flowContinuation';
import { sameContinuationJson } from './continuationContent';
import { freezeOwned } from './ownedContent';

export type RestoreGuard = () => boolean;

export function captureRestoreFields(target: object, keys: readonly string[]): RestoreGuard {
    const before = keys.map(key => [key, Object.getOwnPropertyDescriptor(target, key)] as const);
    if (before.some(([, descriptor]) => !descriptor || !Object.hasOwn(descriptor, 'value') || !descriptor.writable)) throw new Error('Restore models require writable own data fields.');
    return () => before.every(([key, descriptor]) => {
        const current = Object.getOwnPropertyDescriptor(target, key);
        return current && Object.hasOwn(current, 'value') && current.writable && current.value === descriptor!.value;
    });
}

export function captureRestorePrototype(prototype: object) {
    const keys = Reflect.ownKeys(prototype);
    const descriptors = keys.map(key => [key, Object.getOwnPropertyDescriptor(prototype, key)!] as const);
    return (instance: object): boolean => Object.getPrototypeOf(instance) === prototype && Reflect.ownKeys(prototype).length === keys.length
        && descriptors.every(([key, before]) => {
            const after = Object.getOwnPropertyDescriptor(prototype, key);
            return !Object.hasOwn(instance, key) && after && after.value === before.value && after.get === before.get && after.set === before.set;
        });
}

export function restoreDataCurrent(expected: unknown, actual: unknown): boolean {
    try { return sameContinuationJson(expected, actual, { spent: 0 }); } catch { return false; }
}

export function restoreDataSnapshot<T>(value: T): T {
    if (!isBoundedContinuationJson(value)) throw new Error('Current restore model exceeds finite data limits.');
    const json = JSON.stringify(value);
    return freezeOwned(JSON.parse(json) as T);
}

export function restoreSequenceCurrent<T>(before: readonly T[], actual: Iterable<T>): boolean {
    const values = [...actual];
    return before.length === values.length && before.every((value, index) => value === values[index]);
}
