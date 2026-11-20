import type { SourceEditModel } from './editModel';
import type { TextChange } from './editTypes';
import type { SourcePath } from './types';

import { sourceJson } from './commandPrinting';
import { SourceFieldEditor } from './editFields';
import { isRecord } from './editModel';

export type SourceAssignmentEdit =
    | { kind: 'set-assignment'; op: 'add' | 'set' | 'sub'; path: SourcePath; value: unknown }
    | { kind: 'set-assignment'; op: 'toggle'; path: SourcePath };

export function planSourceAssignmentEdit(model: SourceEditModel, edit: SourceAssignmentEdit): TextChange[] {
    const command = model.value(edit.path);
    model.range(edit.path);
    if (!isRecord(command) || command.type !== 'set') throw new Error('Assignment edits require a set command.');
    if (!['add', 'set', 'sub', 'toggle'].includes(edit.op)) throw new Error('The assignment operator is unsupported.');
    if (edit.op !== 'toggle' && (!Object.hasOwn(edit, 'value') || edit.value === undefined)) {
        throw new Error('Choose an explicit value before leaving toggle.');
    }
    const valueText = edit.op === 'toggle' ? undefined : sourceJson(edit.value);
    const node = model.nodes.get(JSON.stringify(edit.path));
    const writer = node && model.line(node.span.start.offset).code.startsWith('set ');
    if (!writer) {
        model.field([...edit.path, 'op']);
        model.field([...edit.path, 'value']);
        const fields = new SourceFieldEditor(model);
        fields.set([...edit.path, 'op'], edit.op);
        if (edit.op === 'toggle') fields.unset([...edit.path, 'value']);
        else if (!Object.hasOwn(command, 'value') || sourceJson(command.value) !== valueText) fields.set([...edit.path, 'value'], edit.value);
        return fields.finish();
    }
    const key = model.field([...edit.path, 'key']);
    if (!key) throw new Error('The assignment key has no unambiguous source token.');
    const value = model.field([...edit.path, 'value']);
    const line = model.line(key.span.start.offset);
    const end = value?.span.end.offset ?? line.codeStart + line.code.length;
    const tail = model.text.slice(key.span.end.offset, end);
    const operator = value ? /^(\s*)(\+=|-=|=)(\s*)$/u.exec(model.text.slice(key.span.end.offset, value.span.start.offset)) : undefined;
    const toggle = !value && /^(\s+)toggle$/u.exec(tail);
    if (!operator && !toggle) throw new Error('The assignment statement shape cannot be edited safely.');
    if (edit.op === 'toggle') {
        if (toggle) return [];
        return [{ end, start: key.span.end.offset, text: `${operator![1] || ' '}toggle` }];
    }
    const symbol = edit.op === 'add' ? '+=' : (edit.op === 'sub' ? '-=' : '=');
    if (toggle) return [{ end, start: key.span.end.offset, text: `${toggle[1]}${symbol} ${valueText}` }];
    const fields = new SourceFieldEditor(model);
    fields.set([...edit.path, 'value'], edit.value);
    const start = key.span.end.offset + operator![1].length;
    return [...fields.finish(), ...(operator![2] === symbol ? [] : [{ end: start + operator![2].length, start, text: symbol }])];
}
