import type { ContinuationWorkBudget, FlowContinuation, PresentationReplay, SceneContinuation } from '../managers/flowContinuation';
import type { RuntimeEntry, Script } from '../types';

export function flowContinuationMatches(continuation: FlowContinuation, injectedCommands: unknown[], replay?: PresentationReplay): boolean {
    try {
        const expected = { injectedCommands: continuation.injectedCommands, ...(continuation.replay ? { replay: continuation.replay } : {}) };
        const actual = { injectedCommands, ...(replay ? { replay: { command: replay.command, kind: replay.kind } } : {}) };
        return sameContinuationJson(expected, actual, { spent: 0 });
    } catch { return false; }
}

export function sameContinuationJson(expected: unknown, actual: unknown, work: ContinuationWorkBudget, depth = 0): boolean {
    if (++work.spent > 200_000 || depth > 64) throw new Error('Continuation content comparison work exceeded.');
    if (expected === null || typeof expected !== 'object') return expected === actual;
    if (actual === null || typeof actual !== 'object' || Array.isArray(expected) !== Array.isArray(actual)
        || Object.getPrototypeOf(actual) !== Object.getPrototypeOf(expected) || Object.getOwnPropertySymbols(actual).length > 0) return false;
    const actualKeys = Object.keys(actual);
    if (Object.getOwnPropertyNames(actual).length !== actualKeys.length + (Array.isArray(actual) ? 1 : 0)) return false;
    const descriptors = actualKeys.map(key => [key, Object.getOwnPropertyDescriptor(actual, key)] as const);
    if (descriptors.some(([, descriptor]) => !descriptor || !Object.hasOwn(descriptor, 'value'))) return false;
    const jsonKeys = descriptors.filter(([, descriptor]) => Array.isArray(actual) || descriptor!.value !== undefined).map(([key]) => key);
    const expectedKeys = Object.keys(expected);
    if (expectedKeys.length !== jsonKeys.length || (Array.isArray(actual) && actual.length !== (expected as unknown[]).length)) return false;
    return expectedKeys.every(key => {
        const descriptor = Object.getOwnPropertyDescriptor(actual, key);
        return descriptor && Object.hasOwn(descriptor, 'value') && sameContinuationJson((expected as Record<string, unknown>)[key], descriptor.value, work, depth + 1);
    });
}

export function sceneContinuationMatches(continuation: SceneContinuation, runtime: RuntimeEntry[], source: Script, templates: [string, Script][]): boolean {
    try {
        if (typeof continuation.sourceFingerprint !== 'string' || continuation.sourceFingerprint.length > 4 * 1024 * 1024
            || templates.some(([name]) => typeof name !== 'string')) return false;
        const expected: unknown = JSON.parse(continuation.sourceFingerprint);
        const actual = [source, templates.toSorted(([left], [right]) => left < right ? -1 : (left > right ? 1 : 0))];
        const work = { spent: 0 };
        return sameContinuationJson(expected, actual, work) && sameContinuationJson(continuation.runtimeScript, runtime, work);
    } catch { return false; }
}
