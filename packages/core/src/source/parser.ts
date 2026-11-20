import type { BaseCommand } from '../types/Commands';
import type { SceneFile } from '../types/GameManifest';
import type { SceneSourceDocument, SceneSourceOptions, SourceDiagnostic, SourceMapping, SourcePath, SourceSyntaxNode } from './types';

import { indexJsonValues, readJsonValue, whitespaceEnd } from './jsonSyntax';
import { createSourceLocator, type SourceLine, splitSourceLines } from './sourceText';

const COMPARISONS: Record<string, string> = { '!=': 'neq', '<': 'lt', '<=': 'lte', '==': 'eq', '>': 'gt', '>=': 'gte' };

export interface ParsedWriterSource {
    diagnostics: SourceDiagnostic[];
    document: SceneSourceDocument;
    scene: SceneFile;
}

class WriterParser {
    private cursor = 0;
    private readonly diagnostics: SourceDiagnostic[] = [];
    private readonly directives = new Set<string>();
    private readonly lines: SourceLine[];
    private readonly locate: ReturnType<typeof createSourceLocator>;
    private readonly mappings: SourceMapping[] = [];
    private readonly metadata: Omit<SceneFile, 'commands'> = { schemaVersion: 2 };
    private readonly options: SceneSourceOptions;
    private readonly text: string;

    constructor(text: string, options: SceneSourceOptions) {
        this.text = text;
        this.options = options;
        this.lines = splitSourceLines(text);
        this.locate = createSourceLocator(text);
    }

    public parse(): ParsedWriterSource {
        const nodes: SourceSyntaxNode[] = [];
        const commands = this.commands(0, [], nodes);
        return {
            diagnostics: this.diagnostics,
            document: { format: 'zerith', mappings: this.mappings, nodes, path: this.options.path, sourceText: this.text },
            scene: { ...this.metadata, commands },
        };
    }

    private attributes(code: string, offset: number, base: number, path: SourcePath, protectedFields: string[]): Record<string, unknown> {
        const result: Record<string, unknown> = {};
        let cursor = whitespaceEnd(code, offset);
        if (cursor === code.length) return result;
        if (code[cursor] !== '[' || !code.endsWith(']')) throw new SyntaxError('Expected [name=JSON-value, ...] attributes.');
        cursor++;
        while (cursor < code.length - 1) {
            cursor = whitespaceEnd(code, cursor);
            const key = /^[A-Za-z_][\w-]*/u.exec(code.slice(cursor))?.[0];
            if (!key) throw new SyntaxError('Expected attribute name.');
            cursor = whitespaceEnd(code, cursor + key.length);
            if (code[cursor] !== '=') throw new SyntaxError('Expected = after attribute name.');
            cursor = whitespaceEnd(code, cursor + 1);
            const start = cursor;
            const token = readJsonValue(code, start);
            if (protectedFields.includes(key)) throw new SyntaxError(`Attribute ${key} is defined by the statement.`);
            if (Object.hasOwn(result, key)) throw new SyntaxError(`Duplicate attribute ${key}.`);
            Object.defineProperty(result, key, { configurable: true, enumerable: true, value: token.value, writable: true });
            for (const range of indexJsonValues(code, start, [...path, key])) {
                this.field(range.path, base + range.start, range.end - range.start, 'json');
            }
            cursor = whitespaceEnd(code, token.end);
            if (cursor === code.length - 1) break;
            if (code[cursor] !== ',') throw new SyntaxError('Expected comma between attributes.');
            cursor++;
            if (whitespaceEnd(code, cursor) === code.length - 1) throw new SyntaxError('Trailing attribute comma is not supported.');
        }
        return result;
    }

    private children(parentIndent: number, path: SourcePath, node: SourceSyntaxNode): BaseCommand[] {
        const next = this.nextCode();
        if (!next || next.indent <= parentIndent) return [];
        if (path.length > 128) {
            this.error('nesting-limit', 'Command nesting exceeds 64 levels.', next);
            while (this.cursor < this.lines.length && (!this.lines[this.cursor].code || this.lines[this.cursor].indent > parentIndent)) this.cursor++;
            return [];
        }
        return this.commands(next.indent, path, node.children);
    }

    private choice(line: SourceLine, path: SourcePath, node: SourceSyntaxNode): BaseCommand {
        if (!line.code.endsWith(':')) throw new SyntaxError('Choice must end with a colon.');
        const attributes = this.attributes(line.code.slice(0, -1), 6, line.codeStart, path, ['options', 'type']);
        const options: Record<string, unknown>[] = [];
        const next = this.nextCode();
        if (!next || next.indent <= line.indent) throw new SyntaxError('Choice requires indented options.');
        const optionIndent = next.indent;
        while (this.cursor < this.lines.length) {
            const option = this.lines[this.cursor];
            if (!option.code) { node.children.push(this.trivia(option)); this.cursor++; continue; }
            if (option.indent < optionIndent) break;
            if (option.tabs) this.error('indent-tabs', 'Use spaces for block indentation.', option);
            const raw = option.code.startsWith('- option ');
            if (option.indent !== optionIndent || !option.code.startsWith('- ') || (!raw && !option.code.endsWith(':'))) {
                this.error('invalid-option', 'Expected - "Label" [attributes]: or - option {JSON object}.', option);
                this.cursor++;
                continue;
            }
            const optionPath = [...path, 'options', options.length];
            const optionNode: SourceSyntaxNode = { children: [], kind: 'command', path: optionPath, span: this.locate(option.start, option.end) };
            node.children.push(optionNode);
            this.cursor++;
            if (raw) {
                options.push(this.rawOption(option, optionPath, optionNode));
                continue;
            }
            const optionCode = option.code.slice(0, -1);
            const label = this.jsonString(optionCode, 2, option.codeStart, [...optionPath, 'label'], 'choice-label');
            const optionAttributes = this.attributes(optionCode, label.end, option.codeStart, optionPath, ['commands', 'label', 'type']);
            const commands = this.children(option.indent, [...optionPath, 'commands'], optionNode);
            options.push({ ...optionAttributes, commands, label: label.value });
            optionNode.span = this.locate(option.start, this.previousEnd(option.end));
        }
        node.span = this.locate(line.start, this.previousEnd(line.end));
        return { ...attributes, options, type: 'choice' };
    }

    private commands(indent: number, path: SourcePath, nodes: SourceSyntaxNode[]): BaseCommand[] {
        const commands: BaseCommand[] = [];
        while (this.cursor < this.lines.length) {
            const line = this.lines[this.cursor];
            if (!line.code) { nodes.push(this.trivia(line)); this.cursor++; continue; }
            if (line.indent < indent || (indent > 0 && line.indent === indent && line.code === 'else:')) break;
            if (line.tabs) this.error('indent-tabs', 'Use spaces for block indentation.', line);
            if (line.indent !== indent) this.error('unexpected-indent', 'Unexpected indentation.', line);
            if (line.code === 'else:') {
                this.error('unexpected-else', 'Else must follow an if block at the same indentation.', line);
                this.cursor++;
                continue;
            }
            if (/^(?:scene|namespace)\s/u.test(line.code)) {
                this.directive(line, indent, nodes);
                this.cursor++;
                continue;
            }
            const commandPath = [...path, commands.length];
            const node: SourceSyntaxNode = { children: [], kind: 'command', path: commandPath, span: this.locate(line.start, line.end) };
            nodes.push(node);
            this.cursor++;
            try {
                const command = this.statement(line, commandPath, node);
                if (command) {
                    commands.push(command);
                    this.mappings.push({ kind: 'command', path: commandPath, span: node.span });
                }
            } catch (error) {
                this.error('invalid-syntax', error instanceof Error ? error.message : 'Invalid statement.', line);
            }
        }
        return commands;
    }

    private conditional(line: SourceLine, path: SourcePath, node: SourceSyntaxNode): BaseCommand {
        const condition = /^if\s+([^\s]+?)\s*(==|!=|>=|<=|>|<)\s*(.+):$/u.exec(line.code);
        if (!condition) throw new SyntaxError('Expected if variable == JSON-value: (also !=, >, >=, <, <=).');
        const valueStart = line.code.lastIndexOf(condition[3]);
        const valueText = condition[3].trimEnd();
        const value = readJsonValue(valueText, 0);
        if (value.end !== valueText.length) throw new SyntaxError('Unexpected text after condition value.');
        this.field([...path, 'key'], line.codeStart + line.code.indexOf(condition[1], 2), condition[1].length, 'identifier');
        this.field([...path, 'value'], line.codeStart + valueStart, valueText.length, 'json');
        const onTrue = this.children(line.indent, [...path, 'onTrue'], node);
        let onFalse: BaseCommand[] | undefined;
        const next = this.nextCode();
        if (next?.indent === line.indent && next.code === 'else:') {
            while (this.lines[this.cursor] !== next) { node.children.push(this.trivia(this.lines[this.cursor])); this.cursor++; }
            const elseNode: SourceSyntaxNode = { children: [], kind: 'else', span: this.locate(next.start, next.end) };
            node.children.push(elseNode);
            this.cursor++;
            onFalse = this.children(line.indent, [...path, 'onFalse'], elseNode);
            elseNode.span = this.locate(next.start, this.previousEnd(next.end));
        }
        node.span = this.locate(line.start, this.previousEnd(line.end));
        return { key: condition[1], onTrue, ...(onFalse ? { onFalse } : {}), op: COMPARISONS[condition[2]], type: 'if', value: value.value };
    }

    private directive(line: SourceLine, indent: number, nodes: SourceSyntaxNode[]): void {
        nodes.push({ children: [], kind: 'directive', span: this.locate(line.start, line.end) });
        const match = /^(scene|namespace)\s+(.+)$/u.exec(line.code)!;
        if (indent !== 0) this.error('nested-directive', 'Scene and namespace directives must be at the root.', line);
        if (this.directives.has(match[1])) this.error('duplicate-directive', `Duplicate ${match[1]} directive.`, line);
        this.directives.add(match[1]);
        try {
            const value = this.name(match[2], line.codeStart + line.code.indexOf(match[2]));
            if (match[1] === 'scene') this.metadata.id = value;
            else this.metadata.localeNamespace = value;
        } catch (error) {
            this.error('invalid-directive', error instanceof Error ? error.message : 'Invalid directive.', line);
        }
    }

    private error(code: string, message: string, line: SourceLine): void {
        this.diagnostics.push({ code, message, severity: 'error', span: this.locate(line.codeStart, line.codeStart + line.code.length) });
    }

    private field(path: SourcePath, start: number, length: number, encoding: 'identifier' | 'json'): void {
        this.mappings.push({ encoding, kind: 'field', path, span: this.locate(start, start + length) });
    }

    private jsonString(code: string, start: number, base: number, path: SourcePath, kind: SourceMapping['kind'] = 'field'): { end: number; value: string } {
        const offset = whitespaceEnd(code, start);
        const token = readJsonValue(code, offset);
        if (typeof token.value !== 'string') throw new SyntaxError('Expected a JSON-quoted string.');
        this.mappings.push({ encoding: 'json', kind, path, span: this.locate(base + offset, base + token.end) });
        return { end: token.end, value: token.value };
    }

    private name(text: string, start: number, path?: SourcePath): string {
        const quoted = text.startsWith('"');
        const value: unknown = quoted ? JSON.parse(text) as unknown : text;
        if (typeof value !== 'string' || !value.trim() || (!quoted && /[\s[\]{}:#=]/u.test(value))) throw new SyntaxError('Expected a name or JSON-quoted string.');
        if (path) this.field(path, start, text.length, quoted ? 'json' : 'identifier');
        return value;
    }

    private nextCode(): SourceLine | undefined {
        for (let index = this.cursor; index < this.lines.length; index++) {
            if (this.lines[index].code.length > 0) return this.lines[index];
        }
    }

    private previousEnd(fallback: number): number {
        return this.lines[this.cursor - 1]?.end ?? fallback;
    }

    private rawCommand(line: SourceLine, path: SourcePath, node: SourceSyntaxNode): BaseCommand {
        const start = line.codeStart + whitespaceEnd(line.code, 7);
        const token = readJsonValue(this.text, start);
        if (!isRecord(token.value) || typeof token.value.type !== 'string') throw new SyntaxError('Command JSON requires an object with a string type.');
        while (this.cursor < this.lines.length && this.lines[this.cursor].start < token.end) this.cursor++;
        const last = this.lines[this.cursor - 1] ?? line;
        const remainder = this.text.slice(token.end, last.end).trim();
        if (remainder && !remainder.startsWith('#')) throw new SyntaxError('Unexpected text after command JSON.');
        node.span = this.locate(line.start, last.end);
        for (const range of indexJsonValues(this.text, start, path)) {
            this.field(range.path, range.start, range.end - range.start, 'json');
        }
        return token.value as BaseCommand;
    }

    private rawOption(line: SourceLine, path: SourcePath, node: SourceSyntaxNode): Record<string, unknown> {
        const start = line.codeStart + whitespaceEnd(line.code, 9);
        const token = readJsonValue(this.text, start);
        if (!isRecord(token.value) || !Object.hasOwn(token.value, 'label') || typeof token.value.label !== 'string'
            || (Object.hasOwn(token.value, 'commands') && !Array.isArray(token.value.commands))) {
            throw new SyntaxError('Option JSON requires an object with a string label and an optional commands array.');
        }
        while (this.cursor < this.lines.length && this.lines[this.cursor].start < token.end) this.cursor++;
        const last = this.lines[this.cursor - 1] ?? line;
        const remainder = this.text.slice(token.end, last.end).trim();
        if (remainder && !remainder.startsWith('#')) throw new SyntaxError('Unexpected text after option JSON.');
        node.span = this.locate(line.start, last.end);
        for (const range of indexJsonValues(this.text, start, path)) {
            const label = range.path.length === path.length + 1 && range.path.at(-1) === 'label';
            this.mappings.push({ encoding: 'json', kind: label ? 'choice-label' : 'field', path: range.path, span: this.locate(range.start, range.end) });
        }
        return token.value;
    }

    private setCommand(line: SourceLine, path: SourcePath): BaseCommand {
        const toggle = /^set\s+([^\s]+)\s+toggle$/u.exec(line.code);
        if (toggle) {
            this.field([...path, 'key'], line.codeStart + line.code.indexOf(toggle[1], 3), toggle[1].length, 'identifier');
            return { key: toggle[1], op: 'toggle', type: 'set' };
        }
        const assignment = /^set\s+([^\s]+?)\s*(\+=|-=|=)\s*(.+)$/u.exec(line.code);
        if (!assignment) throw new SyntaxError('Expected set variable = JSON-value (also +=, -=, or toggle).');
        const start = line.code.lastIndexOf(assignment[3]);
        const value = readJsonValue(assignment[3], 0);
        if (value.end !== assignment[3].length) throw new SyntaxError('Unexpected text after set value.');
        this.field([...path, 'key'], line.codeStart + line.code.indexOf(assignment[1], 3), assignment[1].length, 'identifier');
        this.field([...path, 'value'], line.codeStart + start, assignment[3].length, 'json');
        return { key: assignment[1], op: assignment[2] === '+=' ? 'add' : (assignment[2] === '-=' ? 'sub' : 'set'), type: 'set', value: value.value };
    }

    private statement(line: SourceLine, path: SourcePath, node: SourceSyntaxNode): BaseCommand | undefined {
        const code = line.code;
        if (code.startsWith('command ')) return this.rawCommand(line, path, node);
        if (/^choice(?:\s|:)/u.test(code)) return this.choice(line, path, node);
        if (code.startsWith('if ')) return this.conditional(line, path, node);
        if (code.startsWith('set ')) return this.setCommand(line, path);
        const named = /^(call|goto|jump|label)\s+(.+)$/u.exec(code);
        if (named) {
            const field = named[1] === 'goto' ? 'label' : (named[1] === 'jump' ? 'to' : 'name');
            const start = code.length - named[2].length;
            return { [field]: this.name(named[2], line.codeStart + start, [...path, field]), type: named[1] };
        }
        const quotedSpeakerEnd = code.startsWith('"') ? readJsonValue(code, 0).end : undefined;
        const dialogue = quotedSpeakerEnd === undefined ? /^([^:]*):\s*/u.exec(code) : /^(\s*):\s*/u.exec(code.slice(quotedSpeakerEnd));
        if (dialogue) {
            const speakerText = quotedSpeakerEnd === undefined ? dialogue[1].trim() : code.slice(0, quotedSpeakerEnd);
            const speakerStart = line.codeStart + code.indexOf(speakerText);
            const speaker = speakerText ? this.name(speakerText, speakerStart, [...path, 'speaker']) : '';
            const start = (quotedSpeakerEnd ?? 0) + dialogue[0].length;
            const text = this.jsonString(code, start, line.codeStart, [...path, 'text']);
            const attributes = this.attributes(code, text.end, line.codeStart, path, ['speaker', 'text', 'type']);
            return { ...attributes, speaker, text: text.value, type: 'dialogue' };
        }
        throw new SyntaxError('Expected dialogue, label, choice, set, if, goto, jump, call, or command JSON.');
    }

    private trivia(line: SourceLine): SourceSyntaxNode {
        return { children: [], kind: this.text.slice(line.start, line.end).trim() ? 'comment' : 'blank', span: this.locate(line.start, line.end) };
    }
}

export function parseWriterSource(sourceText: string, options: SceneSourceOptions): ParsedWriterSource {
    return new WriterParser(sourceText, options).parse();
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
