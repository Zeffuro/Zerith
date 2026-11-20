import type { BaseCommand } from '../types/Commands';
import type { TextChange } from './editTypes';
import type { SourceMapping, SourcePath } from './types';

import { printSourceCommand, sourceJson } from './commandPrinting';
import { isRecord, type SourceEditModel } from './editModel';
import { crossNotationOptionText, movedRawOptionText } from './optionMoveText';

export type SourceChoiceOption = { [key: string]: unknown; commands?: BaseCommand[]; label: string; };

export type SourceOptionEdit =
    | { choicePath: SourcePath; index: number; kind: 'insert-option'; option: SourceChoiceOption }
    | { choicePath: SourcePath; index: number; kind: 'move-option'; path: SourcePath }
    | { kind: 'delete-option'; path: SourcePath };

type OptionList = { array?: SourceMapping; choicePath: SourcePath; indent: number; options: unknown[] };

export function planSourceOptionEdit(model: SourceEditModel, edit: SourceOptionEdit): TextChange[] {
    if (edit.kind === 'insert-option') {
        const list = optionList(model, edit.choicePath);
        checkIndex(edit.index, list.options.length);
        const text = list.array ? sourceJson(edit.option) : printOption(model, edit.option, list.indent);
        return [insertion(model, list, edit.index, text)];
    }
    const source = model.optionRange(edit.path);
    const sourceChoice = edit.path.slice(0, -2);
    const list = optionList(model, sourceChoice);
    if (edit.kind === 'delete-option') return [deletion(model, list, edit.path)];
    const target = optionList(model, edit.choicePath);
    checkIndex(edit.index, target.options.length);
    if (edit.choicePath.length >= edit.path.length && edit.path.every((part, index) => edit.choicePath[index] === part)) throw new Error('An option cannot move into itself or one of its descendant choices.');
    if (JSON.stringify(sourceChoice) === JSON.stringify(edit.choicePath) && (edit.index === edit.path.at(-1) || edit.index === Number(edit.path.at(-1)) + 1)) return [];
    const text = !!list.array === !!target.array ? (list.array ? model.text.slice(source.start, source.end) : movedOption(model, edit.path, target.indent))
        : crossNotationOptionText(model, edit.path, source, target);
    return [deletion(model, list, edit.path, true), insertion(model, target, edit.index, text)];
}

function checkIndex(index: number, length: number): void {
    if (!Number.isSafeInteger(index) || index < 0 || index > length) throw new Error('Option insertion index is outside the original choice options.');
}

function deletion(model: SourceEditModel, list: OptionList, path: SourcePath, moving = false): TextChange {
    const range = model.optionRange(path);
    if (!list.array) {
        if (list.options.length === 1) throw new Error('A writer choice requires at least one option. Delete the choice command or edit its source instead.');
        return { end: range.end, start: moving ? range.leadingStart : range.start, text: '' };
    }
    const index = Number(path.at(-1));
    if (list.options.length === 1) return { end: range.end, start: range.start, text: '' };
    return index + 1 < list.options.length
        ? { end: model.optionRange([...list.choicePath, 'options', index + 1]).start, start: range.start, text: '' }
        : { end: range.end, start: model.optionRange([...list.choicePath, 'options', index - 1]).end, text: '' };
}

function insertion(model: SourceEditModel, list: OptionList, index: number, text: string): TextChange {
    if (list.array) {
        const start = list.options.length === 0 ? list.array.span.start.offset + 1
            : (index < list.options.length ? model.optionRange([...list.choicePath, 'options', index]).start
                : model.optionRange([...list.choicePath, 'options', index - 1]).end);
        return { end: start, start, text: list.options.length === 0 ? text : (index < list.options.length ? `${text},` : `,${text}`) };
    }
    const boundary = model.optionRange([...list.choicePath, 'options', index < list.options.length ? index : index - 1]);
    const start = index < list.options.length ? boundary.leadingStart : boundary.end;
    return { end: start, start, text: (start > 0 && model.text[start - 1] !== '\n' ? model.newline : '') + text };
}

function movedOption(model: SourceEditModel, path: SourcePath, indent: number): string {
    const raw = movedRawOptionText(model, path, indent);
    if (raw !== undefined) return raw;
    const range = model.optionRange(path);
    const prefix = ' '.repeat(indent);
    const original = ' '.repeat(range.indent);
    const text = model.text.slice(range.leadingStart, range.end).split(/(?<=\n)/u).map(line => {
        if (!line.trim()) return line;
        if (!line.startsWith(original)) throw new Error('This option has outdented interior source; move it directly in source.');
        return prefix + line.slice(original.length);
    }).join('');
    return text.endsWith('\n') ? text : text + model.newline;
}

function optionList(model: SourceEditModel, choicePath: SourcePath): OptionList {
    const choice = model.value(choicePath);
    if (!isRecord(choice) || choice.type !== 'choice' || !model.commandPaths.has(JSON.stringify(choicePath)) || !Array.isArray(choice.options)) throw new Error('Expected a known choice option collection; plugin payloads stay opaque.');
    const field = model.field([...choicePath, 'options']);
    if (field && model.text[field.span.start.offset] === '[') return { array: field, choicePath, indent: 0, options: choice.options };
    const node = model.nodes.get(JSON.stringify(choicePath));
    if (!node || !model.line(node.span.start.offset).code.startsWith('choice')) throw new Error('This choice has no safe editable option collection. Edit its source directly.');
    const first = choice.options.length > 0 ? model.optionRange([...choicePath, 'options', 0]) : undefined;
    if (!first) throw new Error('A writer choice requires at least one existing option. Edit its source directly.');
    return { choicePath, indent: first.indent, options: choice.options };
}

function printOption(model: SourceEditModel, option: SourceChoiceOption, indent: number): string {
    const prefix = ' '.repeat(Math.max(0, indent - model.unit.length));
    const printed = printSourceCommand({ options: [option], type: 'choice' }, prefix, model.unit, model.newline);
    const header = `${prefix}choice:${model.newline}`;
    if (!printed.startsWith(header)) throw new Error('This option cannot be represented by writer syntax. Insert it directly in source.');
    return printed.slice(header.length);
}
