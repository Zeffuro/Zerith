export type DebugSourceDiagnostic = Readonly<{
    code: 'ambiguous-label' | 'ambiguous-lineId' | 'invalid-source' | 'unidentified-dialogue';
    count?: number; message: string; path?: DebugSourcePath; selector?: DebugSourceTarget['selector']; unit?: DebugSourceTarget['unit'];
}>;
export type DebugSourcePath = readonly (number | string)[];
export type DebugSourceTarget = Readonly<{
    key: string; path: DebugSourcePath; selector: Readonly<{ kind: 'label' | 'lineId'; value: string }>;
    unit: Readonly<{ kind: 'macro' | 'scene'; name: string }>;
}>;
export type DebugSourceTargetIndex = Readonly<{
    counts: Readonly<{ ambiguous: number; commands: number; dialogue: number; labels: number; opaque: number; unidentified: number; units: number }>;
    diagnostics: readonly DebugSourceDiagnostic[]; status: 'ready'; targets: readonly DebugSourceTarget[];
}> | Readonly<{ diagnostics: readonly DebugSourceDiagnostic[]; status: 'unavailable' }>;
export type DebugSourceUnit = Readonly<{ commands: readonly unknown[]; kind: 'macro' | 'scene'; name: string }>;

const MAX_CHARACTERS = 8 * 1024 * 1024, MAX_COMMANDS = 200_000;

export function buildDebugSourceTargets(input: unknown): DebugSourceTargetIndex {
    const counts = { ambiguous: 0, commands: 0, dialogue: 0, labels: 0, opaque: 0, unidentified: 0, units: 0 };
    const diagnostics: DebugSourceDiagnostic[] = [], targets: DebugSourceTarget[] = [];
    const active = new Set<object>(), unitKeys = new Set<string>();
    let characters = 0, pathParts = 0, selectorsCount = 0;
    const diagnostic = (value: DebugSourceDiagnostic) => {
        if (diagnostics.length >= 256) throw new Error('Source diagnostics exceed their limit.');
        diagnostics.push(Object.freeze(value));
    };
    const string = (value: unknown, limit: number, empty = false): string => {
        if (typeof value !== 'string' || (!empty && value.length === 0) || value.length > limit) throw new Error('Source identity string is unavailable or exceeds its limit.');
        characters += value.length;
        if (characters > MAX_CHARACTERS) throw new Error('Source identities exceed their aggregate string limit.');
        return value;
    };
    const spend = () => { if (++counts.commands > MAX_COMMANDS) throw new Error('Source command inspection exceeds its limit.'); };
    try {
        const units = array(input, 10_000);
        for (let index = 0; index < units; index++) {
            const value = object(own(input, String(index))), kind = own(value, 'kind');
            if (kind !== 'scene' && kind !== 'macro') throw new Error('Source unit kind is unavailable.');
            const name = string(own(value, 'name'), 4096), unit = Object.freeze({ kind, name });
            const unitKey = tuple(kind, name);
            if (unitKeys.has(unitKey)) throw new Error('Source unit identity is duplicated.');
            unitKeys.add(unitKey); counts.units++;
            let firstUnidentified: DebugSourcePath | undefined;
            let unidentified = 0;
            const selectors = new Map<string, { count: number; path: DebugSourcePath; selector: DebugSourceTarget['selector'] }>();
            // eslint-disable-next-line unicorn/consistent-function-scoping -- Bind selectors to this authored unit.
            const select = (kind: 'label' | 'lineId', value: string, path: DebugSourcePath) => {
                const key = tuple(kind, value), previous = selectors.get(key);
                if (previous) previous.count++;
                else {
                    if (++selectorsCount > 10_000) throw new Error('Source target selectors exceed their limit.');
                    selectors.set(key, { count: 1, path, selector: Object.freeze({ kind, value }) });
                }
            };
            // eslint-disable-next-line unicorn/consistent-function-scoping -- Bind recursive traversal to this authored unit.
            const visit = (commands: unknown, prefix: DebugSourcePath, depth: number): void => {
                if (depth > 64 || prefix.length > 255) throw new Error('Source nesting exceeds its limit.');
                const length = array(commands, MAX_COMMANDS - counts.commands);
                if (active.has(commands as object)) throw new Error('Source command collections contain a cycle.');
                active.add(commands as object);
                for (let index = 0; index < length; index++) {
                    spend();
                    const command = object(own(commands, String(index))), type = string(own(command, 'type'), 4096);
                    if ((pathParts += prefix.length + 1) > 1_000_000) throw new Error('Source paths exceed their aggregate limit.');
                    const path = Object.freeze([...prefix, index]);
                    if (type === 'dialogue') {
                        counts.dialogue++;
                        const raw = own(command, 'lineId');
                        if (raw !== undefined && typeof raw !== 'string') throw new Error('Dialogue line ID must be a string when present.');
                        if (typeof raw === 'string') string(raw, MAX_CHARACTERS, true);
                        const id = typeof raw === 'string' ? raw.trim() : '';
                        if (id && id.length <= 512) select('lineId', id, path);
                        else {
                            counts.unidentified++; unidentified++; firstUnidentified ??= path;
                        }
                    } else if (type === 'label') {
                        counts.labels++;
                        select('label', string(own(command, 'name'), 4096, true), path);
                    } else if (!known.has(type)) counts.opaque++;
                    const children = childKeys.get(type) ?? [];
                    for (const key of children) {
                        const value = own(command, key);
                        if (value !== undefined || type === 'block') visit(value, [...path, key], depth + 1);
                    }
                    if (type === 'choice') {
                        const options = own(command, 'options'), length = array(options, MAX_COMMANDS - counts.commands);
                        if (active.has(options as object)) throw new Error('Source choice options contain a cycle.');
                        active.add(options as object);
                        for (let option = 0; option < length; option++) {
                            spend();
                            const children = own(object(own(options, String(option))), 'commands');
                            if (children !== undefined) visit(children, [...path, 'options', option, 'commands'], depth + 1);
                        }
                        active.delete(options as object);
                    }
                }
                active.delete(commands as object);
            };
            visit(own(value, 'commands'), [], 0);
            if (unidentified > 0) diagnostic({ code: 'unidentified-dialogue', count: unidentified, message: `${unidentified} dialogues have no usable stable line ID.`, path: firstUnidentified, unit });
            for (const { count, path, selector } of selectors.values()) {
                if (count === 1) {
                    const key = string(debugSourceTargetKey(unit, selector), MAX_CHARACTERS);
                    targets.push(Object.freeze({ key, path, selector, unit }));
                } else {
                    counts.ambiguous += count;
                    diagnostic({ code: selector.kind === 'label' ? 'ambiguous-label' : 'ambiguous-lineId', message: `Selector occurs ${count} times in this authored unit.`, selector, unit });
                }
            }
        }
        return Object.freeze({ counts: Object.freeze(counts), diagnostics: Object.freeze(diagnostics), status: 'ready', targets: Object.freeze(targets) });
    } catch (error) {
        const descriptor = error && typeof error === 'object' ? Object.getOwnPropertyDescriptor(error, 'message') : undefined;
        const message = typeof descriptor?.value === 'string' ? descriptor.value.slice(0, 512) : 'Source target index is unavailable.';
        return Object.freeze({ diagnostics: Object.freeze([Object.freeze({ code: 'invalid-source', message })]), status: 'unavailable' });
    }
}

export function debugSourceTargetKey(unit: DebugSourceTarget['unit'], selector: DebugSourceTarget['selector']): string {
    return tuple(unit.kind, unit.name, selector.kind, selector.value);
}

const childKeys = new Map<string, readonly string[]>([['block', ['commands']], ['for', ['body']], ['if', ['onFalse', 'onTrue']], ['while', ['body']]]);
const known = new Set(['background', 'bgm', 'block', 'call', 'choice', 'dialogue', 'flash', 'for', 'goto', 'if', 'item', 'jump', 'label', 'scene_change', 'set', 'sfx', 'shake', 'sprite', 'transition', 'wait', 'weather', 'while']);
function array(value: unknown, limit: number): number {
    if (!Array.isArray(value)) throw new Error('Source command collection must be an array.');
    const descriptor = Object.getOwnPropertyDescriptor(value, 'length');
    const length: unknown = descriptor?.value;
    if (typeof length !== 'number' || !Number.isSafeInteger(length) || length < 0 || length > limit) throw new Error('Source command collection exceeds its work limit.');
    return length;
}
function object(value: unknown): object {
    if (!value || typeof value !== 'object' || Array.isArray(value) || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) throw new Error('Source command data requires own plain objects.');
    return value;
}
function own(value: unknown, key: string): unknown {
    if (!value || typeof value !== 'object') throw new Error('Source data is unavailable.');
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor && (!Object.hasOwn(descriptor, 'value') || !descriptor.enumerable)) throw new Error('Source fields require enumerable own data.');
    return descriptor?.value;
}

function tuple(...values: string[]): string {
    let key = '[';
    for (let index = 0; index < values.length; index++) key += `${index ? ',' : ''}${JSON.stringify(values[index])}`;
    return `${key}]`;
}
