import { describe, expect, it } from 'vitest';

import type { SourceAssignmentEdit } from '../assignmentEdits';

import { planSourceAssignmentEdit } from '../assignmentEdits';
import { SourceEditModel } from '../editModel';
import { parseSceneSource } from '../sceneSource';
import { editSceneSource } from '../sourceEdits';

function edit(text: string, intent: SourceAssignmentEdit) {
    const parsed = parseSceneSource(text, { format: 'zerith' });
    if (!parsed.success) throw new Error(parsed.diagnostics.map(issue => issue.message).join('\n'));
    const changes = planSourceAssignmentEdit(new SourceEditModel(parsed.document, parsed.scene), intent);
    let result = text;
    for (const change of changes.toSorted((a, b) => b.start - a.start)) result = result.slice(0, change.start) + change.text + result.slice(change.end);
    return result;
}

describe('explicit assignment source shapes', () => {
    it.each(['=', '+=', '-='])('replaces %s with toggle while retaining indentation, key, comment and CRLF', operator => {
        const source = `if flag == true:\r\n  # Keep 🐈\r\n  set score   ${operator}  { "opaque": [1, 2] }   # unchanged\r\n`;
        expect(edit(source, { kind: 'set-assignment', op: 'toggle', path: [0, 'onTrue', 0] }))
            .toBe('if flag == true:\r\n  # Keep 🐈\r\n  set score   toggle   # unchanged\r\n');
    });

    it('adds required separator when a compact assignment becomes toggle', () => {
        expect(edit('set score=1 # keep', { kind: 'set-assignment', op: 'toggle', path: [0] })).toBe('set score toggle # keep');
    });

    it.each([{ op: 'set', symbol: '=' }, { op: 'add', symbol: '+=' }, { op: 'sub', symbol: '-=' }] as const)('requires a new explicit value for $op from toggle', ({ op, symbol }) => {
        expect(edit('set score   toggle # keep\n', { kind: 'set-assignment', op, path: [0], value: 7 }))
            .toBe(`set score   ${symbol} 7 # keep\n`);
    });

    it('retains operator whitespace and opaque object source when only the operator changes', () => {
        const source = 'set payload  =   { "keep": [1,  2] } # source\n';
        expect(edit(source, { kind: 'set-assignment', op: 'add', path: [0], value: { keep: [1, 2] } }))
            .toBe(source.replace('  =   ', '  +=   '));
    });

    it('changes raw fields without reprinting untouched properties or nested payloads', () => {
        const source = 'command {"type":"set", "key":"score", "value":2, "payload": { "keep": [1,  2] }} # keep\n';
        const result = edit(source, { kind: 'set-assignment', op: 'toggle', path: [0] });
        expect(result).toContain('"payload": { "keep": [1,  2] }');
        expect(result).not.toContain('"value"');
        expect(result).toContain('"op": "toggle"');
        expect(result).toMatch(/ # keep\n$/u);
    });

    it('adds an explicit raw value without rewriting the command object', () => {
        const source = 'command { "type":"set", "key":"score", "op":"toggle", "payload": {"keep":  1} }';
        expect(edit(source, { kind: 'set-assignment', op: 'set', path: [0], value: false }))
            .toBe('command { "type":"set", "key":"score", "op":"set", "payload": {"keep":  1}, "value": false }');
    });

    it.each([{}, { value: undefined }, { value: Number.POSITIVE_INFINITY }])('refuses an invalid explicit value atomically: %j', value => {
        const source = 'set score toggle # keep\n';
        expect(() => edit(source, { kind: 'set-assignment', op: 'set', path: [0], ...value } as SourceAssignmentEdit)).toThrow(/explicit value|finite JSON/u);
        expect(source).toBe('set score toggle # keep\n');
    });

    it('refuses replacement of existing nested value source and duplicate raw fields', () => {
        expect(() => edit('set score = {"keep": 1}', { kind: 'set-assignment', op: 'set', path: [0], value: { keep: 2 } })).toThrow(/individual fields/u);
        expect(() => edit('command {"type":"set","key":"score","op":"set","op":"add","value":1}', { kind: 'set-assignment', op: 'toggle', path: [0] })).toThrow(/ambiguous/u);
        expect(() => edit('command {"type":"set","key":"score","value":1,"value":2}', { kind: 'set-assignment', op: 'toggle', path: [0] })).toThrow(/ambiguous/u);
    });

    it('keeps plugin command payloads opaque', () => {
        const source = 'command {"type":"plugin_custom","payload":{"type":"set","key":"score","value":1}}';
        expect(() => edit(source, { kind: 'set-assignment', op: 'toggle', path: [0, 'payload'] })).toThrow(/known command/u);
    });

    it('validates complete source transactions and preserves exact nested raw payload bytes', () => {
        const source = 'command {"type":"block","commands":[{"type":"set","key":"score","value":4,"payload": {"keep":  1}}]} # keep\r\n';
        const parsed = parseSceneSource(source, { format: 'zerith' });
        const result = editSceneSource(parsed.document, [{ kind: 'set-assignment', op: 'toggle', path: [0, 'commands', 0] }]);
        expect(result.success).toBe(true);
        if (!result.success) throw new Error(result.error);
        expect(result.scene.commands[0].commands).toEqual([{ key: 'score', op: 'toggle', payload: { keep: 1 }, type: 'set' }]);
        expect(result.sourceText).toContain('"payload": {"keep":  1}');
        expect(result.sourceText).toMatch(/ # keep\r\n$/u);
        expect(parsed.document.sourceText).toBe(source);
    });

    it('refuses a whole batch when assignment value is missing and leaves parsed input intact', () => {
        const source = 'set first = 1\nset second toggle # keep\n';
        const parsed = parseSceneSource(source, { format: 'zerith' });
        const result = editSceneSource(parsed.document, [
            { kind: 'set-field', path: [0, 'value'], value: 2 },
            { kind: 'set-assignment', op: 'set', path: [1] } as SourceAssignmentEdit,
        ]);
        expect(result.success).toBe(false);
        if (!result.success) expect(result.error).toContain('explicit value');
        expect(parsed.document.sourceText).toBe(source);
        if (parsed.success) expect(parsed.scene.commands[0].value).toBe(1);
    });
});
