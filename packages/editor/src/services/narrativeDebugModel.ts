import type { BaseCommand, ExecutionContext, Script, Serializable } from '@zeffuro/zerith-core';
import type { SceneSourceResult, SourceSpan } from '@zeffuro/zerith-core/source';

import type { NarrativeSourceBinding } from './narrativeSourceBacking';

export type NarrativeCommand = {
    commandType?: string;
    execution: ExecutionContext;
    lineId?: string;
    sourceBinding?: NarrativeSourceBinding;
    sourceFile?: string;
    sourceIssue?: string;
    sourceSignature?: string;
    sourceText?: string;
    unitSignature?: string;
};
export type NarrativeVariableChange = { after?: string; before?: string; key: string };
type Unit = { kind: 'macro' | 'scene'; name: string };

export function cloneNarrativeData(value: unknown, budget = 200_000, omitUndefined = false): Serializable {
    const active = new Set<object>();
    let nodes = 0;
    const clone = (item: unknown, depth: number): Serializable => {
        if (++nodes > budget || depth > 64) throw new Error('Diagnostic data exceeds inspection limits.');
        if (item === null || typeof item === 'string' || typeof item === 'boolean') return item;
        if (typeof item === 'number' && Number.isFinite(item)) return item;
        if (typeof item !== 'object' || !item) throw new Error('Diagnostic data must contain finite JSON values.');
        if (active.has(item)) throw new Error('Diagnostic data contains a cycle.');
        const array = Array.isArray(item);
        if (!array && Object.getPrototypeOf(item) !== Object.prototype && Object.getPrototypeOf(item) !== null) throw new Error('Diagnostic data must contain plain objects.');
        active.add(item);
        const output: Record<string, Serializable> | Serializable[] = array ? [] : {};
        for (const key of Reflect.ownKeys(item)) {
            if (array && key === 'length') continue;
            if (typeof key !== 'string') throw new Error('Diagnostic data cannot contain symbol keys.');
            const descriptor = Object.getOwnPropertyDescriptor(item, key);
            if (!descriptor || !('value' in descriptor)) throw new Error('Diagnostic data cannot contain accessors.');
            if (!descriptor.enumerable) continue;
            if (!array && omitUndefined && descriptor.value === undefined) continue;
            if (array && (!/^(?:0|[1-9]\d*)$/u.test(key) || Number(key) >= item.length)) throw new Error('Diagnostic arrays cannot contain named properties.');
            Object.defineProperty(output, key, { configurable: true, enumerable: true, value: clone(descriptor.value, depth + 1), writable: true });
        }
        if (array && Object.keys(output).length !== item.length) throw new Error('Diagnostic arrays cannot contain holes.');
        active.delete(item);
        return output;
    };
    return clone(value, 0);
}

export function describeNarrativeOrigin(execution: ExecutionContext): string {
    const origin = execution.provenance.origin;
    if (origin.kind === 'unknown') return `Unknown: ${origin.reason}`;
    if (origin.kind === 'generated') return `Generated: ${origin.reason}${origin.owner ? ` (${origin.owner.unit.kind} ${origin.owner.unit.name})` : ''}`;
    return `${origin.address.unit.kind} ${origin.address.unit.name} / ${origin.address.path.join(' / ')}`;
}

export function diffNarrativeVariables(previous: ReadonlyMap<string, string>, current: ReadonlyMap<string, string>): NarrativeVariableChange[] {
    return [...new Set([...previous.keys(), ...current.keys()])].toSorted()
        .filter(key => previous.get(key) !== current.get(key))
        .map(key => ({ after: current.get(key), before: previous.get(key), key }));
}

export function narrativeDataSignature(value: unknown, budget = 10_000): string {
    const detached = cloneNarrativeData(value, budget, true);
    const encode = (item: Serializable): string => {
        if (!item || typeof item !== 'object') return JSON.stringify(item);
        if (Array.isArray(item)) return `[${item.map(element => encode(element)).join(',')}]`;
        return `{${Object.keys(item).map(key => `${JSON.stringify(key)}:${encode(Object.getOwnPropertyDescriptor(item, key)!.value as Serializable)}`).join(',')}}`;
    };
    return encode(detached);
}

export function narrativeVariableSignature(state: Record<string, Serializable>): Map<string, string> {
    const signature = new Map<string, string>();
    const keys = Object.keys(state).toSorted();
    if (keys.length > 2000) throw new Error('Variable inspection exceeds 2,000 keys.');
    const detached = cloneNarrativeData(state, 10_000) as Record<string, Serializable>;
    let bytes = 0;
    for (const key of keys) {
        const value = JSON.stringify(Object.getOwnPropertyDescriptor(detached, key)!.value);
        bytes += 2 * (key.length + value.length);
        if (bytes > 1024 * 1024) throw new Error('Variable inspection exceeds 1 MiB.');
        signature.set(key, value);
    }
    return signature;
}

export function readNarrativeCommand(execution: ExecutionContext, read: (unit: Unit) => Script | undefined, backing?: NarrativeSourceBinding | string): NarrativeCommand {
    const origin = execution.provenance.origin;
    const script = origin.kind === 'authored' ? read(origin.address.unit) : undefined;
    const command = commandAt(script, origin.kind === 'authored' ? origin.address.path : []);
    const sourceFile = typeof backing === 'string' ? backing : backing?.descriptor.file;
    const lineId = data(command, 'lineId');
    const text = data(command, 'text');
    let source: { sourceIssue?: string; sourceSignature?: string; unitSignature?: string } = {};
    if (command) {
        try { source = { sourceSignature: narrativeDataSignature(command), unitSignature: script ? narrativeUnitSignature(script) : undefined }; }
        catch (error) { source = { sourceIssue: error instanceof Error ? error.message : 'Source data is unavailable.' }; }
    }
    return Object.freeze({ commandType: execution.commandType, execution,
        ...source,
        ...(typeof backing === 'object' ? { sourceBinding: backing } : {}),
        ...(origin.kind === 'authored' && typeof sourceFile === 'string' && sourceFile ? { sourceFile } : {}),
        ...(typeof lineId === 'string' ? { lineId } : {}),
        ...(typeof text === 'string' ? { sourceText: text } : {}) });
}

export function resolveNarrativeLocation(command: NarrativeCommand, input: {
    document: (path: string) => SceneSourceResult | undefined;
    previewSourceFile?: string;
    scenePaths?: Record<string, string | undefined>;
}): { file: string; path: (number | string)[]; span: SourceSpan } | undefined {
    const origin = command.execution.provenance.origin;
    if (origin.kind !== 'authored' || origin.address.unit.kind !== 'scene' || !command.sourceSignature) return;
    const file = command.sourceFile;
    if (typeof file !== 'string') return;
    const result = input.document(file);
    if (!result?.success) return;
    const current = commandAt(result.scene.commands, origin.address.path);
    if (!current || narrativeDataSignature(current) !== command.sourceSignature) return;
    const mapping = result.document.mappings.find(entry => entry.kind === 'command' && JSON.stringify(entry.path) === JSON.stringify(origin.address.path));
    if (!mapping) return;
    return { file, path: [...origin.address.path], span: mapping.span };
}

function commandAt(script: Script | undefined, path: readonly (number | string)[]): BaseCommand | undefined {
    let current: unknown = script;
    for (const part of path) current = data(current, String(part));
    return current && typeof current === 'object' && !Array.isArray(current) && typeof data(current, 'type') === 'string' ? current as BaseCommand : undefined;
}

function data(record: unknown, key: string): unknown {
    return record && typeof record === 'object' ? Object.getOwnPropertyDescriptor(record, key)?.value : undefined;
}

const frozenUnits = new WeakMap<Script, string>();

export function narrativeUnitSignature(script: Script): string {
    const cached = frozenUnits.get(script);
    if (cached) return cached;
    const signature = narrativeDataSignature(script, 200_000);
    if (signature.length > 4 * 1024 * 1024) throw new Error('Authored unit exceeds debugger inspection limits.');
    if (deeplyFrozen(script)) frozenUnits.set(script, signature);
    return signature;
}


function deeplyFrozen(root: object): boolean {
    const seen = new Set<object>();
    const queue = [root];
    while (queue.length > 0) {
        const value = queue.pop()!;
        if (seen.has(value)) continue;
        if (!Object.isFrozen(value)) return false;
        seen.add(value);
        for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(value))) {
            if (!Object.hasOwn(descriptor, 'value')) return false;
            if (descriptor.value && typeof descriptor.value === 'object') queue.push(descriptor.value as object);
        }
    }
    return true;
}
