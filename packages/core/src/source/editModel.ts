import type { SceneFile } from '../types/GameManifest';
import type { SceneSourceDocument, SourceMapping, SourcePath, SourceSyntaxNode } from './types';

import { commandChildKeys } from './commandStructure';
import { readJsonValue, whitespaceEnd } from './jsonSyntax';
import { type SourceLine, splitSourceLines } from './sourceText';

export interface CommandRange {
    end: number;
    indent: number;
    leadingStart: number;
    notation: 'json' | 'writer';
    start: number;
}

export interface JsonProperty {
    end: number;
    key: string;
    start: number;
    valueStart: number;
}

export interface SourceList {
    array?: SourceMapping;
    commands: unknown[];
    header?: SourceLine;
    indent: number;
    missing?: { field: string; path: SourcePath };
    node?: SourceSyntaxNode;
    parentPath: SourcePath;
}

export class SourceEditModel {
    public readonly commandPaths = new Set<string>();
    public readonly fields = new Map<string, SourceMapping[]>();
    public readonly lines: SourceLine[];
    public readonly newline: string;
    public readonly nodes = new Map<string, SourceSyntaxNode>();
    public readonly optionPaths = new Set<string>();
    public readonly scene: SceneFile;
    public readonly text: string;
    public readonly unit: string;

    constructor(document: SceneSourceDocument, scene: SceneFile) {
        this.scene = scene;
        this.text = document.sourceText;
        this.lines = splitSourceLines(this.text);
        this.newline = /\r\n/u.test(this.text) ? '\r\n' : '\n';
        for (const mapping of document.mappings) {
            if (mapping.kind === 'command') continue;
            const key = JSON.stringify(mapping.path);
            const fields = this.fields.get(key) ?? [];
            fields.push(mapping);
            this.fields.set(key, fields);
        }
        const visit = (nodes: SourceSyntaxNode[]) => {
            for (const node of nodes) {
                if (node.path) this.nodes.set(JSON.stringify(node.path), node);
                visit(node.children);
            }
        };
        visit(document.nodes);
        let width = Number.POSITIVE_INFINITY;
        for (const node of this.nodes.values()) {
            const indent = this.line(node.span.start.offset).indent;
            if (indent > 0) width = Math.min(width, indent);
        }
        this.unit = ' '.repeat(Number.isFinite(width) ? width : 4);
        const collect = (commands: unknown[], path: SourcePath): void => {
            for (const [index, command] of commands.entries()) {
                if (!isRecord(command)) continue;
                const commandPath = [...path, index];
                this.commandPaths.add(JSON.stringify(commandPath));
                for (const key of commandChildKeys(String(command.type))) if (Array.isArray(command[key])) collect(command[key], [...commandPath, key]);
                if (command.type === 'choice' && Array.isArray(command.options)) {
                    for (const [optionIndex, option] of (command.options as unknown[]).entries()) {
                        if (!isRecord(option)) continue;
                        const optionPath = [...commandPath, 'options', optionIndex];
                        this.optionPaths.add(JSON.stringify(optionPath));
                        if (Array.isArray(option.commands)) collect(option.commands, [...optionPath, 'commands']);
                    }
                }
            }
        };
        collect(scene.commands, []);
    }

    public field(path: SourcePath): SourceMapping | undefined {
        for (let length = 1; length <= path.length; length++) {
            if ((this.fields.get(JSON.stringify(path.slice(0, length)))?.length ?? 0) > 1) throw new Error('The field has ambiguous duplicate source tokens in its path.');
        }
        const mappings = this.fields.get(JSON.stringify(path)) ?? [];
        return mappings[0];
    }

    public line(offset: number): SourceLine {
        let low = 0;
        let high = this.lines.length;
        while (low + 1 < high) {
            const middle = Math.floor((low + high) / 2);
            if (this.lines[middle].start <= offset) low = middle;
            else high = middle;
        }
        const line = this.lines[low];
        if (!line) throw new Error('The source location has no editable line.');
        return line;
    }

    public list(parentPath: SourcePath): SourceList {
        const value = this.value(parentPath);
        if (parentPath.length === 0) return { commands: this.scene.commands, indent: 0, parentPath };
        const field = parentPath.at(-1);
        if (typeof field !== 'string') throw new Error('The destination must identify a command array.');
        const ownerPath = parentPath.slice(0, -1);
        const owner = this.value(ownerPath);
        const option = field === 'commands' && this.optionPaths.has(JSON.stringify(ownerPath));
        if (!isRecord(owner) || (!option && (!this.commandPaths.has(JSON.stringify(ownerPath)) || !commandChildKeys(String(owner.type)).includes(field)))) throw new Error('The destination is not a known command collection; plugin payloads stay opaque.');
        if (value !== undefined && !Array.isArray(value)) throw new Error('The destination is not a command array.');
        const array = this.field(parentPath);
        if (array && this.text[array.span.start.offset] === '[') return { array, commands: value as unknown[], indent: 0, parentPath };
        const node = this.nodes.get(JSON.stringify(ownerPath));
        if (!node || /^(?:command |- option )/u.test(this.line(node.span.start.offset).code)) {
            if (value === undefined && this.field(ownerPath)) return { commands: [], indent: 0, missing: { field, path: ownerPath }, parentPath };
            throw new Error('This raw JSON collection has no safe editable source range. Edit its source directly.');
        }
        const header = field === 'onFalse' ? node.children.find(child => child.kind === 'else') : node;
        const firstNode = Array.isArray(value) && value.length > 0 ? this.nodes.get(JSON.stringify([...parentPath, 0])) : undefined;
        const indent = firstNode ? this.line(firstNode.span.start.offset).indent : this.line(node.span.start.offset).indent + this.unit.length;
        return { commands: (value as undefined | unknown[]) ?? [], header: header && this.line(header.span.start.offset), indent, missing: header ? undefined : { field, path: ownerPath }, node, parentPath };
    }

    public optionRange(path: SourcePath): CommandRange {
        if (!isRecord(this.value(path)) || !this.optionPaths.has(JSON.stringify(path))) throw new Error('Expected a known choice option path; plugin payloads stay opaque.');
        return this.sourceRange(path);
    }

    public range(path: SourcePath): CommandRange {
        const value = this.value(path);
        if (!isRecord(value) || typeof value.type !== 'string' || !this.commandPaths.has(JSON.stringify(path))) throw new Error('Expected a known command path; plugin payloads stay opaque.');
        return this.sourceRange(path);
    }

    public value(path: SourcePath): unknown {
        let value: unknown = this.scene.commands;
        for (const key of path) {
            if (!value || typeof value !== 'object' || !Object.hasOwn(value, key)) return;
            value = (value as Record<string, unknown>)[key];
        }
        return value;
    }

    private lineIndex(offset: number): number {
        let low = 0;
        let high = this.lines.length;
        while (low < high) {
            const middle = Math.floor((low + high) / 2);
            if (this.lines[middle].start < offset) low = middle + 1;
            else high = middle;
        }
        return low;
    }

    private sourceRange(path: SourcePath): CommandRange {
        const node = this.nodes.get(JSON.stringify(path));
        if (!node) {
            const field = this.field(path);
            if (!field) throw new Error('This command has no editable source range.');
            return { end: field.span.end.offset, indent: 0, leadingStart: field.span.start.offset, notation: 'json', start: field.span.start.offset };
        }
        const line = this.line(node.span.start.offset);
        let end = line.end;
        let cursor = this.lineIndex(line.start);
        while (cursor < this.lines.length && this.lines[cursor].start < node.span.end.offset) {
            const child = this.lines[cursor++];
            if (child.code || (child.indent > line.indent && this.text.slice(child.start, child.end).trim())) end = child.end;
        }
        if (line.code.endsWith(':')) {
            while (cursor < this.lines.length) {
                const trailing = this.lines[cursor++];
                const content = this.text.slice(trailing.start, trailing.end).trim();
                if (trailing.code || (content && trailing.indent <= line.indent)) break;
                if (content) end = trailing.end;
            }
        }
        let leadingStart = line.start;
        cursor = this.lineIndex(line.start) - 1;
        while (cursor >= 0) {
            const previous = this.lines[cursor--];
            if (previous.code || previous.indent !== line.indent || !this.text.slice(previous.start, previous.end).trim().startsWith('#')) break;
            leadingStart = previous.start;
        }
        return { end, indent: line.indent, leadingStart, notation: 'writer', start: line.start };
    }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function jsonProperties(text: string, start: number): JsonProperty[] {
    const properties: JsonProperty[] = [];
    let cursor = whitespaceEnd(text, start + 1);
    while (text[cursor] !== '}') {
        const propertyStart = cursor;
        const key = readJsonValue(text, cursor);
        cursor = whitespaceEnd(text, whitespaceEnd(text, key.end) + 1);
        const value = readJsonValue(text, cursor);
        properties.push({ end: value.end, key: String(key.value), start: propertyStart, valueStart: cursor });
        cursor = whitespaceEnd(text, value.end);
        if (text[cursor] !== ',') break;
        cursor = whitespaceEnd(text, cursor + 1);
    }
    return properties;
}
