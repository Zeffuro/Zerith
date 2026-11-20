import type { BaseCommand } from '../types/Commands';

const COMPARISONS: Record<string, string> = { eq: '==', gt: '>', gte: '>=', lt: '<', lte: '<=', neq: '!=' };

export function printSourceCommand(command: BaseCommand, indent: string, unit: string, newline: string): string {
    sourceJson(command);
    const nested = (commands: unknown, prefix = indent + unit): string => {
        if (!Array.isArray(commands)) throw new TypeError('Nested commands must be an array.');
        return (commands as BaseCommand[]).map(child => printSourceCommand(child, prefix, unit, newline)).join('');
    };
    const line = (text: string) => `${indent}${text}${newline}`;
    if (command.type === 'dialogue' && typeof command.speaker === 'string' && typeof command.text === 'string') {
        const attributes_ = attributes(command, ['speaker', 'text', 'type']);
        if (attributes_ !== undefined && (command.speaker === '' || command.speaker.trim())) return line(`${command.speaker === '' ? '' : name(command.speaker)}: ${sourceJson(command.text)}${attributes_}`);
    }
    if (['call', 'goto', 'jump', 'label'].includes(command.type)) {
        const field = command.type === 'goto' ? 'label' : (command.type === 'jump' ? 'to' : 'name');
        if (typeof command[field] === 'string' && command[field].trim() && Object.keys(command).every(key => key === field || key === 'type')) return line(`${command.type} ${name(command[field])}`);
    }
    if (command.type === 'set' && typeof command.key === 'string' && plainName(command.key)
        && Object.keys(command).every(key => ['key', 'op', 'type', 'value'].includes(key))) {
        if (command.op === 'toggle' && !Object.hasOwn(command, 'value')) return line(`set ${command.key} toggle`);
        const op = command.op === 'add' ? '+=' : (command.op === 'sub' ? '-=' : '=');
        if ((command.op === undefined || (typeof command.op === 'string' && ['add', 'set', 'sub'].includes(command.op))) && Object.hasOwn(command, 'value')) return line(`set ${command.key} ${op} ${sourceJson(command.value)}`);
    }
    const comparison = command.op === undefined ? '==' : (typeof command.op === 'string' ? COMPARISONS[command.op] : undefined);
    if (command.type === 'if' && typeof command.key === 'string' && plainName(command.key)
        && Object.keys(command).every(key => ['key', 'onFalse', 'onTrue', 'op', 'type', 'value'].includes(key))
        && Object.hasOwn(command, 'value') && comparison) {
        return line(`if ${command.key} ${comparison} ${sourceJson(command.value)}:`)
            + nested(command.onTrue ?? []) + (Object.hasOwn(command, 'onFalse') ? line('else:') + nested(command.onFalse) : '');
    }
    if (command.type === 'choice' && Array.isArray(command.options) && command.options.length > 0) {
        const attributes_ = attributes(command, ['options', 'type']);
        const options = command.options as Record<string, unknown>[];
        if (attributes_ !== undefined && options.every(option => option && typeof option.label === 'string' && attributes(option, ['commands', 'label']) !== undefined)) {
            return line(`choice${attributes_}:`) + options.map(option => `${indent}${unit}- ${sourceJson(option.label)}${attributes(option, ['commands', 'label'])}:${newline}`
                + nested(option.commands ?? [], indent + unit + unit)).join('');
        }
    }
    return line(`command ${sourceJson(command)}`);
}

export function sourceJson(value: unknown): string {
    const pending = [value];
    const seen = new WeakSet<object>();
    while (pending.length > 0) {
        const entry = pending.pop();
        if (!entry || typeof entry !== 'object' || seen.has(entry)) continue;
        seen.add(entry);
        if (!Array.isArray(entry) && Object.getPrototypeOf(entry) !== Object.prototype && Object.getPrototypeOf(entry) !== null) throw new TypeError('Source values must be plain JSON objects.');
        if (Object.getOwnPropertySymbols(entry).length > 0 || Object.hasOwn(entry, 'toJSON')) throw new TypeError('Source values cannot contain hidden serialization behavior.');
        if (Array.isArray(entry)) {
            for (let index = 0; index < entry.length; index++) if (!Object.hasOwn(entry, index)) throw new TypeError('Source arrays cannot contain holes.');
        }
        for (const key of Object.keys(entry)) {
            const descriptor = Object.getOwnPropertyDescriptor(entry, key)!;
            if (descriptor.get || descriptor.set) throw new TypeError('Source values cannot contain accessors.');
            pending.push(descriptor.value as unknown);
        }
    }
    const serialized = JSON.stringify(value, (_key, entry: unknown) => {
        if (entry === undefined || typeof entry === 'function' || typeof entry === 'symbol' || typeof entry === 'bigint'
            || (typeof entry === 'number' && !Number.isFinite(entry))) throw new TypeError('Source values must contain only finite JSON data.');
        if (entry && typeof entry === 'object' && !Array.isArray(entry)
            && Object.getPrototypeOf(entry) !== Object.prototype && Object.getPrototypeOf(entry) !== null) throw new TypeError('Source values must be plain JSON objects.');
        return entry;
    });
    if (serialized === undefined) throw new TypeError('Source values must contain JSON data.');
    return serialized;
}

function attributes(object: Record<string, unknown>, excluded: string[]): string | undefined {
    const entries = Object.entries(object).filter(([key]) => !excluded.includes(key));
    if (entries.some(([key]) => !/^[A-Za-z_][\w-]*$/u.test(key))) return;
    return entries.length === 0 ? '' : ` [${entries.map(([key, value]) => `${key}=${sourceJson(value)}`).join(', ')}]`;
}

function name(value: string): string {
    return value && plainName(value) ? value : sourceJson(value);
}

function plainName(value: string): boolean {
    return !!value && !/[\s[\]{}:#="]/u.test(value);
}
