import type { SourceEdit, SourceEditResult, TextChange } from './editTypes';
import type { SceneSourceDocument, SceneSourceResult, SourcePath } from './types';

import { SchemaRegistry } from '../schemas';
import { planSourceAssignmentEdit } from './assignmentEdits';
import { crossNotationCommandText } from './commandMoveText';
import { printSourceCommand, sourceJson } from './commandPrinting';
import { SourceFieldEditor } from './editFields';
import { type CommandRange, SourceEditModel, type SourceList } from './editModel';
import { planSourceOptionEdit } from './optionEdits';
import { parseSceneSource } from './sceneSource';

export function editParsedSceneSource(initial: Extract<SceneSourceResult, { success: true }>, edits: SourceEdit[]): SourceEditResult {
    const { document } = initial;
    const currentText = document.sourceText;
    try {
        assertFieldIntents(edits);
        const model = new SourceEditModel(initial.document, initial.scene);
        const fields = new SourceFieldEditor(model);
        const changes: TextChange[] = [];
        for (const edit of edits) {
            switch (edit.kind) {
                case 'delete-command': {
                    changes.push(deleteChange(model, edit.path));
                    break;
                }
                case 'delete-option':
                case 'insert-option':
                case 'move-option': {
                    changes.push(...planSourceOptionEdit(model, edit));
                    break;
                }
                case 'insert-command': {
                const list = model.list(edit.parentPath);
                validateIndex(edit.index, list.commands.length);
                if (list.missing && !list.node) fields.set([...list.missing.path, list.missing.field], [edit.command]);
                else changes.push(insertChange(model, list, edit.index, list.array ? sourceJson(edit.command) : printSourceCommand(edit.command, ' '.repeat(list.indent), model.unit, model.newline)));
                    break;
                }
                case 'set-assignment': {
                    changes.push(...planSourceAssignmentEdit(model, edit));
                    break;
                }
                case 'set-field': {
                    fields.set(edit.path, edit.value);
                    break;
                }
                case 'unset-field': {
                    fields.unset(edit.path);
                    break;
                }
                default: {
                const source = model.range(edit.path);
                const sourceParent = edit.path.slice(0, -1);
                const sourceIndex = edit.path.at(-1);
                const list = model.list(edit.parentPath);
                validateIndex(edit.index, list.commands.length);
                if (edit.parentPath.length >= edit.path.length && edit.path.every((part, index) => edit.parentPath[index] === part)) throw new Error('A command cannot move into itself or its descendants.');
                if (JSON.stringify(sourceParent) === JSON.stringify(edit.parentPath) && (edit.index === sourceIndex || edit.index === Number(sourceIndex) + 1)) continue;
                if (list.missing && !list.node) throw new Error('Moving into a missing JSON collection requires an explicit source edit.');
                const text = (source.notation === 'json') === !!list.array
                    ? (source.notation === 'json' ? model.text.slice(source.start, source.end) : movedWriterText(model, source, list.indent))
                    : crossNotationCommandText(model, edit.path, source, list);
                changes.push(deleteChange(model, edit.path, true), insertChange(model, list, edit.index, text));
                }
            }
        }
        changes.push(...fields.finish());
        const sourceText = applyChanges(currentText, changes);
        if (sourceText === currentText) return { ...initial, sourceText };
        const result = parseSceneSource(sourceText, { format: document.format, path: document.path });
        if (!result.success) return { error: result.diagnostics.filter(diagnostic => diagnostic.severity === 'error')
            .map(diagnostic => `${document.path ?? 'source'}:${diagnostic.span.start.line}:${diagnostic.span.start.column}: ${diagnostic.message}`).join('\n'), success: false };
        return { ...result, sourceText };
    } catch (error) {
        return { error: error instanceof Error ? error.message : 'The source transaction could not be represented safely.', success: false };
    }
}

// Paths and insertion boundaries refer to the original document, including moves.
export function editSceneSource(document: SceneSourceDocument, edits: SourceEdit[], currentText = document.sourceText): SourceEditResult {
    if (document.sourceText !== currentText) return { error: 'Source changed since this document was parsed.', success: false };
    if (document.format !== 'zerith') return { error: 'Lossless structural edits require writer source. Keep JSON in its existing editor.', success: false };
    try {
        const revision = SchemaRegistry.revision;
        const initial = parseSceneSource(currentText, { format: document.format, path: document.path });
        if (!initial.success) return { error: 'Fix source diagnostics before applying visual edits.', success: false };
        const result = editParsedSceneSource(initial, edits);
        return SchemaRegistry.revision === revision ? result : { error: 'Command schemas changed during the source transaction. Retry the edit.', success: false };
    } catch (error) {
        return { error: error instanceof Error ? error.message : 'The source transaction could not be validated.', success: false };
    }
}

function applyChanges(text: string, changes: TextChange[]): string {
    const insertions = new Map<number, TextChange[]>();
    const replacements: TextChange[] = [];
    for (const change of changes) {
        if (change.start < 0 || change.end < change.start || change.end > text.length) throw new Error('An edit has an invalid source range.');
        if (change.start === change.end) {
            const insertion = insertions.get(change.start) ?? [];
            insertion.push(change);
            insertions.set(change.start, insertion);
        }
        else {replacements.push(change);}
    }
    const additions = [...insertions].map(([start, group]) => ({ end: start, start, text: group.toSorted((left, right) => (left.order ?? 0) - (right.order ?? 0)).map(change => change.text).join('') }));
    const sorted = [...replacements, ...additions].toSorted((left, right) => left.start - right.start || left.end - right.end);
    const chunks: string[] = [];
    let cursor = 0;
    for (const change of sorted) {
        if (change.start < cursor) throw new Error('Source edits overlap. Apply these intents in separate transactions.');
        chunks.push(text.slice(cursor, change.start), change.text);
        cursor = change.end;
    }
    chunks.push(text.slice(cursor));
    return chunks.join('');
}

function assertFieldIntents(edits: SourceEdit[]): void {
    type Branch = { children: Map<number | string, Branch>; claimed: boolean };
    const root: Branch = { children: new Map(), claimed: false };
    for (const edit of edits) {
        const claims = edit.kind === 'set-field' || edit.kind === 'unset-field' ? [edit.path]
            : (edit.kind === 'set-assignment' ? [[...edit.path, 'op'], [...edit.path, 'value']] : []);
        for (const path of claims) {
            let branch = root;
            for (const part of path) {
                if (branch.claimed) throw new Error('Multiple field intents overlap at the same or nested source paths.');
                let child = branch.children.get(part);
                if (!child) { child = { children: new Map(), claimed: false }; branch.children.set(part, child); }
                branch = child;
            }
            if (branch.claimed || branch.children.size > 0) throw new Error('Multiple field intents overlap at the same or nested source paths.');
            branch.claimed = true;
        }
    }
}

function deleteChange(model: SourceEditModel, path: SourcePath, moving = false): TextChange {
    const range = model.range(path);
    if (range.notation === 'writer') return { end: range.end, start: moving ? range.leadingStart : range.start, text: '' };
    const list = model.list(path.slice(0, -1));
    const index = Number(path.at(-1));
    if (!list.array) throw new Error('The raw command has no known containing JSON array.');
    if (list.commands.length === 1) return { end: range.end, start: range.start, text: '' };
    return index + 1 < list.commands.length
        ? { end: model.range([...list.parentPath, index + 1]).start, start: range.start, text: '' }
        : { end: range.end, start: model.range([...list.parentPath, index - 1]).end, text: '' };
}

function insertChange(model: SourceEditModel, list: SourceList, index: number, text: string): TextChange {
    if (list.array) {
        const start = list.commands.length === 0 ? list.array.span.start.offset + 1
            : (index < list.commands.length ? model.range([...list.parentPath, index]).start
                : model.range([...list.parentPath, index - 1]).end);
        return { end: start, start, text: list.commands.length === 0 ? text : (index < list.commands.length ? `${text},` : `,${text}`) };
    }
    const last = list.commands.length - 1;
    const start = index < list.commands.length ? model.range([...list.parentPath, index]).leadingStart
        : (last >= 0 ? model.range([...list.parentPath, last]).end
            : list.header?.end ?? (list.node ? model.range(list.parentPath.slice(0, -1)).end : model.text.length));
    const before = start > 0 && model.text[start - 1] !== '\n' ? model.newline : '';
    const elseHeader = list.missing && list.node ? `${' '.repeat(model.line(list.node.span.start.offset).indent)}else:${model.newline}` : '';
    return { end: start, order: -2 * list.indent + (elseHeader ? 1 : 0), start, text: before + elseHeader + text };
}

function movedWriterText(model: SourceEditModel, range: CommandRange, indent: number): string {
    const oldPrefix = ' '.repeat(range.indent);
    const prefix = ' '.repeat(indent);
    const raw = model.text.slice(range.leadingStart, range.end);
    const text = raw.split(/(?<=\n)/u).map(line => {
        if (!line.trim()) return line;
        if (!line.startsWith(oldPrefix)) throw new Error('This raw command has outdented interior lines; move it in source instead.');
        return prefix + line.slice(oldPrefix.length);
    }).join('');
    return text.endsWith('\n') ? text : text + model.newline;
}

function validateIndex(index: number, length: number): void {
    if (!Number.isSafeInteger(index) || index < 0 || index > length) throw new Error('Insertion index is outside the original command list.');
}
