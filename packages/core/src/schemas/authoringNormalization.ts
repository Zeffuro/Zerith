import type { BaseCommand } from '../types/Commands';

import { commandChildKeys } from '../source/commandStructure';
import { authoringRecord, combineAuthoringFields, copyAuthoringData, ownAuthoringValue } from './authoringData';

type Issue = { message: string; path: PropertyKey[] };
type Result = { data: unknown; success: true } | { error: { issues: Issue[] }; success: false };
type Schema = { safeParse(value: unknown): Result };
type Schemas = { base: Schema; builtins: ReadonlyMap<string, Schema>; condition: Schema; onInvalid?: (index: number, result: Extract<Result, { success: false }>) => void; option: Schema; registry: ReadonlyMap<string, Schema>; unknownIsInvalid?: boolean; };

export function normalizeAuthoringScript(script: unknown[], schemas: Schemas): BaseCommand[] {
    let detached: unknown[];
    try { detached = copyAuthoringData(script) as unknown[]; }
    catch (error) {
        return script.map((command, index) => {
            const result = failure(error instanceof Error ? error.message : 'Authoring data cannot be copied.');
            if (schemas.onInvalid) schemas.onInvalid(index, result); else warn(index, result);
            return command as BaseCommand;
        });
    }
    const normalize = (value: unknown): Result => {
        const type = ownAuthoringValue(value, 'type');
        const schema = typeof type === 'string' ? schemas.registry.get(type) : undefined;
        if (!schema) {
            if (schemas.unknownIsInvalid) return failure('Unknown builtin command type.', ['type']);
            const parsed = schemas.base.safeParse({ type });
            return parsed.success ? { data: value, success: true } : parsed;
        }
        // Registered schemas own their complete output, including deliberate reordering.
        if (!authoringRecord(value) || schemas.builtins.get(String(type)) !== schema) return schema.safeParse(value);
        const shell = { ...value };
        for (const key of commandChildKeys(String(type))) if (Array.isArray(shell[key])) shell[key] = [];
        if (type === 'choice' && Array.isArray(shell.options)) shell.options = [];
        if (type === 'if' || type === 'while') for (const key of ['all', 'any']) if (Array.isArray(shell[key])) shell[key] = [];
        const parsed = schema.safeParse(shell);
        if (!parsed.success || !authoringRecord(parsed.data)) return parsed;
        const output = combineAuthoringFields(value, parsed.data);
        const collection = (children: unknown, path: PropertyKey[]): Result => {
            if (!Array.isArray(children)) return { data: children, success: true };
            const result: unknown[] = [];
            for (const [index, child] of children.entries()) {
                const parsed = normalize(child);
                if (!parsed.success) return prefix(parsed, [...path, index]);
                result.push(parsed.data);
            }
            return { data: result, success: true };
        };
        for (const key of commandChildKeys(String(type))) {
            if (!Array.isArray(value[key])) continue;
            const parsed = collection(value[key], [key]);
            if (!parsed.success) return parsed;
            Object.defineProperty(output, key, { configurable: true, enumerable: true, value: parsed.data, writable: true });
        }
        if (type === 'choice' && Array.isArray(value.options)) {
            const options: unknown[] = [];
            for (const [index, option] of value.options.entries()) {
                if (!authoringRecord(option)) return failure('Expected a choice option object.', ['options', index]);
                const optionShell = { ...option };
                if (Array.isArray(optionShell.commands)) optionShell.commands = [];
                for (const key of ['all', 'any']) if (Array.isArray(optionShell[key])) optionShell[key] = [];
                const parsed = schemas.option.safeParse(optionShell);
                if (!parsed.success) return prefix(parsed, ['options', index]);
                if (!authoringRecord(parsed.data)) return failure('Expected a choice option object.', ['options', index]);
                const next = combineAuthoringFields(option, parsed.data);
                const conditions = normalizeConditions(option, next, schemas.condition);
                if (!conditions.success) return prefix(conditions, ['options', index]);
                if (Array.isArray(option.commands)) {
                    const children = collection(option.commands, ['options', index, 'commands']);
                    if (!children.success) return children;
                    next.commands = children.data;
                }
                options.push(next);
            }
            output.options = options;
        }
        if (type === 'if' || type === 'while') {
            const conditions = normalizeConditions(value, output, schemas.condition);
            if (!conditions.success) return conditions;
        }
        if (type === 'dialogue' && authoringRecord(value.voice) && authoringRecord(output.voice)) output.voice = combineAuthoringFields(value.voice, output.voice);
        if (type === 'item' && authoringRecord(value.changes)) output.changes = value.changes;
        return { data: output, success: true };
    };
    return detached.map((command, index) => {
        const result = normalize(command);
        if (!result.success) { if (schemas.onInvalid) schemas.onInvalid(index, result); else warn(index, result); return script[index] as BaseCommand; }
        return result.data as BaseCommand;
    });
}

export function parseAuthoringSceneEnvelope(value: unknown, schema: Schema): Result {
    let detached: unknown;
    try { detached = copyAuthoringData(value); }
    catch (error) { return failure(error instanceof Error ? error.message : 'Authoring data cannot be copied.'); }
    const parsed = schema.safeParse(detached);
    if (!parsed.success || !authoringRecord(detached) || !authoringRecord(parsed.data)) return parsed;
    const data = combineAuthoringFields(detached, parsed.data);
    if (authoringRecord(detached.graph)) data.graph = detached.graph;
    return { data, success: true };
}

export function parseStrictBuiltInScript(script: unknown[], schemas: Schemas): Result {
    let invalid: Extract<Result, { success: false }> | undefined;
    const data = normalizeAuthoringScript(script, { ...schemas, onInvalid: (index, result) => { invalid ??= prefix(result, [index]); }, unknownIsInvalid: true });
    return invalid ?? { data, success: true };
}
function failure(message: string, path: PropertyKey[] = []): Extract<Result, { success: false }> {
    return { error: { issues: [{ message, path }] }, success: false };
}
function normalizeConditions(original: Record<string, unknown>, output: Record<string, unknown>, schema: Schema): Result {
    for (const key of ['all', 'any']) {
        if (!Array.isArray(original[key])) continue;
        const conditions: unknown[] = [];
        for (const [index, value] of original[key].entries()) {
            const parsed = schema.safeParse(value);
            if (!parsed.success) return prefix(parsed, [key, index]);
            conditions.push(authoringRecord(value) && authoringRecord(parsed.data) ? combineAuthoringFields(value, parsed.data) : parsed.data);
        }
        output[key] = conditions;
    }
    return { data: output, success: true };
}
function prefix(result: Extract<Result, { success: false }>, path: PropertyKey[]): Extract<Result, { success: false }> {
    return { error: { issues: result.error.issues.map(issue => ({ ...issue, path: [...path, ...issue.path] })) }, success: false };
}

function warn(index: number, result: Extract<Result, { success: false }>): void {
    console.warn(`[Schema] Invalid command at index ${index}:`, result.error.issues);
}
