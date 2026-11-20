import type { TextChange } from './editTypes';
import type { SourcePath } from './types';

import { sourceJson } from './commandPrinting';
import { isRecord, jsonProperties, type JsonProperty, SourceEditModel } from './editModel';
import { readJsonValue, whitespaceEnd } from './jsonSyntax';

interface FieldContainer {
    close: number;
    key: string;
    kind: 'attributes' | 'object';
    open: number;
    properties: JsonProperty[];
}

export class SourceFieldEditor {
    private readonly additions = new Map<string, { container: FieldContainer; fields: Map<string, unknown> }>();
    private readonly changes: TextChange[] = [];
    private readonly intents = new Set<string>();
    private readonly model: SourceEditModel;
    private readonly removals = new Map<string, { container: FieldContainer; keys: Set<string> }>();

    constructor(model: SourceEditModel) { this.model = model; }

    public finish(): TextChange[] {
        for (const { container, keys } of this.removals.values()) {
            const properties = container.properties;
            const kept = properties.filter(property => !keys.has(property.key));
            if (kept.length === 0) {
                const addition = this.additions.get(container.key);
                if (addition) {
                    this.changes.push({ end: properties.at(-1)!.end, start: properties[0].start, text: this.formatEntries(container, addition.fields).join(`,${this.separator(container, properties[0])}`) });
                    this.additions.delete(container.key);
                    continue;
                }
                this.changes.push({ end: container.kind === 'attributes' ? container.close + 1 : container.close, start: container.kind === 'attributes' ? container.open : container.open + 1, text: '' });
                continue;
            }
            for (let index = 0; index < properties.length; index++) {
                if (!keys.has(properties[index].key)) continue;
                const start = index;
                while (index + 1 < properties.length && keys.has(properties[index + 1].key)) index++;
                const next = properties[index + 1];
                this.changes.push(next
                    ? { end: next.start, start: properties[start].start, text: '' }
                    : { end: properties[index].end, start: properties[start - 1].end, text: '' });
            }
        }
        for (const { container, fields } of this.additions.values()) {
            const entries = this.formatEntries(container, fields);
            const removed = this.removals.get(container.key)?.keys;
            const last = container.properties.findLast(property => !removed?.has(property.key));
            if (container.open === container.close) {
                this.changes.push({ end: container.open, start: container.open, text: ` [${entries.join(', ')}]` });
            } else {
                const separator = this.separator(container, last);
                this.changes.push({ end: last?.end ?? container.open + 1, start: last?.end ?? container.open + 1, text: `${last ? ',' : ''}${last ? separator : ''}${entries.join(`,${separator}`)}` });
            }
        }
        return this.changes;
    }

    public set(path: SourcePath, value: unknown): void {
        const pathKey = JSON.stringify(path);
        this.recordIntent(pathKey);
        if (this.model.commandPaths.has(pathKey) || this.model.optionPaths.has(pathKey)) throw new Error('Use explicit structural intents for commands and options; do not replace their source projection.');
        const serialized = sourceJson(value);
        const field = this.model.field(path);
        if (field) {
            const original = this.model.text.slice(field.span.start.offset, field.span.end.offset);
            let text = serialized;
            if (field.encoding === 'identifier') {
                if (typeof value !== 'string' || !value.trim()) throw new Error('This identifier requires a nonempty string.');
                const quotedAllowed = ['label', 'name', 'speaker', 'to'].includes(String(path.at(-1)));
                if (/[\s[\]{}:#="]/u.test(value)) {
                    if (!quotedAllowed) throw new Error('This variable requires a plain name; edit its source directly.');
                } else text = value;
            } else {
                const previous: unknown = JSON.parse(original);
                if (sourceJson(previous) === serialized) return;
                if (previous !== null && typeof previous === 'object') {
                    const ownerPath = path.slice(0, -1);
                    const owner = this.model.value(ownerPath);
                    if (path.at(-1) !== 'presentation' || !this.model.commandPaths.has(JSON.stringify(ownerPath))
                        || !isRecord(owner) || owner.type !== 'dialogue') {
                        throw new Error('Edit individual fields inside existing objects and arrays; their untouched source must be preserved.');
                    }
                }
            }
            if (text !== original) this.changes.push({ end: field.span.end.offset, start: field.span.start.offset, text });
            return;
        }
        if (this.model.value(path) === value) return;
        const ownerPath = path.slice(0, -1);
        const key = path.at(-1);
        if (typeof key !== 'string' || !key) throw new Error('Set-field requires an object field path.');
        const owner = this.model.value(ownerPath);
        const node = this.model.nodes.get(JSON.stringify(ownerPath));
        if (key === 'op' && isRecord(owner) && node && !this.model.line(node.span.start.offset).code.startsWith('command ')) {
            const comparison: Record<string, string> = { eq: '==', gt: '>', gte: '>=', lt: '<', lte: '<=', neq: '!=' };
            const assignment: Record<string, string> = { add: '+=', set: '=', sub: '-=' };
            const replacement = typeof value === 'string' ? (owner.type === 'if' ? comparison[value] : assignment[value]) : undefined;
            const keyField = this.model.field([...ownerPath, 'key']);
            const valueField = this.model.field([...ownerPath, 'value']);
            if (replacement && keyField && valueField && ['if', 'set'].includes(String(owner.type))) {
                const start = keyField.span.end.offset;
                const original = this.model.text.slice(start, valueField.span.start.offset);
                const operator = /==|!=|>=|<=|\+=|-=|>|<|=/u.exec(original);
                if (operator) {
                    this.changes.push({ end: start + operator.index + operator[0].length, start: start + operator.index, text: replacement });
                    return;
                }
            }
            throw new Error('This operator change needs a different statement shape; edit its source directly.');
        }
        if (key === 'speaker' && isRecord(owner) && owner.type === 'dialogue' && node && this.model.line(node.span.start.offset).code.startsWith(':')) {
            const start = this.model.line(node.span.start.offset).codeStart;
            this.changes.push({ end: start, start, text: serialized });
            return;
        }
        const container = this.container(ownerPath);
        if (container.kind === 'attributes' && !/^[A-Za-z_][\w-]*$/u.test(key)) throw new Error('This attribute name requires raw command JSON. Edit its source directly.');
        if (container.properties.some(property => property.key === key)) throw new Error('This field is part of the statement syntax and has no scalar source token.');
        const addition = this.additions.get(container.key) ?? { container, fields: new Map<string, unknown>() };
        if (addition.fields.has(key)) throw new Error('Multiple edits target the same missing field.');
        addition.fields.set(key, value);
        this.additions.set(container.key, addition);
    }

    public unset(path: SourcePath): void {
        this.recordIntent(JSON.stringify(path));
        this.model.field(path);
        if (this.model.value(path) === undefined) return;
        const key = path.at(-1);
        if (typeof key !== 'string') throw new Error('Unset-field requires an object field path.');
        const container = this.container(path.slice(0, -1));
        if (!container.properties.some(property => property.key === key)) throw new Error('This field is required by statement syntax; edit the statement source directly.');
        const removal = this.removals.get(container.key) ?? { container, keys: new Set<string>() };
        removal.keys.add(key);
        this.removals.set(container.key, removal);
    }

    private container(path: SourcePath): FieldContainer {
        const field = this.model.field(path);
        if (field && this.model.text[field.span.start.offset] === '{') {
            return { close: field.span.end.offset - 1, key: `object:${field.span.start.offset}`, kind: 'object', open: field.span.start.offset, properties: jsonProperties(this.model.text, field.span.start.offset) };
        }
        const owner = this.model.value(path);
        const node = this.model.nodes.get(JSON.stringify(path));
        const option = this.model.optionPaths.has(JSON.stringify(path));
        if (!node || !isRecord(owner) || (!option && !['choice', 'dialogue'].includes(String(owner.type)))) throw new Error('This field cannot be represented as an attribute. Edit its source directly.');
        const line = this.model.line(node.span.start.offset);
        const end = line.codeStart + line.code.length - (line.code.endsWith(':') ? 1 : 0);
        const properties: JsonProperty[] = [];
        let open = end;
        let close = end;
        let cursor = line.codeStart;
        while (cursor < end) {
            if (this.model.text[cursor] === '"') { cursor = readJsonValue(this.model.text, cursor).end; continue; }
            if (this.model.text[cursor] !== '[') { cursor++; continue; }
            open = cursor;
            close = end - 1;
            cursor = whitespaceEnd(this.model.text, cursor + 1);
            while (cursor < close) {
                const start = cursor;
                const name = /^[A-Za-z_][\w-]*/u.exec(this.model.text.slice(cursor))?.[0];
                if (!name) throw new Error('The attribute list is not safely editable.');
                cursor = whitespaceEnd(this.model.text, whitespaceEnd(this.model.text, cursor + name.length) + 1);
                const value = readJsonValue(this.model.text, cursor);
                properties.push({ end: value.end, key: name, start, valueStart: cursor });
                cursor = whitespaceEnd(this.model.text, value.end);
                if (this.model.text[cursor] !== ',') break;
                cursor = whitespaceEnd(this.model.text, cursor + 1);
            }
            break;
        }
        return { close, key: `attributes:${line.start}`, kind: 'attributes', open, properties };
    }

    private formatEntries(container: FieldContainer, fields: Map<string, unknown>): string[] {
        return [...fields].map(([key, value]) => container.kind === 'attributes' ? `${key}=${sourceJson(value)}` : `${sourceJson(key)}: ${sourceJson(value)}`);
    }

    private recordIntent(path: string): void {
        if (this.intents.has(path)) throw new Error('Multiple field intents target the same source path.');
        this.intents.add(path);
    }

    private separator(container: FieldContainer, last?: JsonProperty): string {
        return container.kind === 'object' && this.model.text.slice(container.open, container.close).includes('\n')
            ? `${this.model.newline}${' '.repeat(last ? this.model.line(last.start).indent : 0)}` : ' ';
    }
}
