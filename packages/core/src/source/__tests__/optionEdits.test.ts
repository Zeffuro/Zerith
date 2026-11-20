import { describe, expect, it } from 'vitest';

import type { SourceOptionEdit } from '../optionEdits';

import { parseSceneSource } from '../sceneSource';
import { editSceneSource } from '../sourceEdits';

function edit(text: string, intent: SourceOptionEdit) {
    const initial = parseSceneSource(text, { format: 'zerith', path: 'chapter.zerith' });
    if (!initial.success) throw new Error(JSON.stringify(initial.diagnostics));
    const result = editSceneSource(initial.document, [intent]);
    if (!result.success) throw new Error(result.error);
    return result;
}

const source = '# File note\r\nchoice [id="route"]: # Keep choice\r\n  # A direction\r\n  - "A" [id="a", labelId="a.label", custom={"keep": [1,  2]}]: # A note\r\n    aria:   "A voiced" [lineId="a.line", voice="a.ogg"] # Body note\r\n    # A tail\r\n  # B direction\r\n  - "B" [id="b", labelId="b.label"]:\r\n    set enabled toggle\r\n# Outside\r\ncall end\r\n';

describe('explicit choice option source transactions', () => {
    it.each([0, 1, 2])('inserts option at original boundary %i without rewriting its neighbors', index => {
        const result = edit(source, { choicePath: [0], index, kind: 'insert-option', option: { commands: [{ name: 'new', type: 'call' }], id: 'new', label: 'New', labelId: 'new.label' } });
        const added = '  - "New" [id="new", labelId="new.label"]:\r\n    call new\r\n';
        const position = index === 0 ? source.indexOf('  # A direction') : (index === 1 ? source.indexOf('  # B direction') : source.indexOf('# Outside'));
        expect(result.sourceText).toBe(source.slice(0, position) + added + source.slice(position));
        expect((result.scene.commands[0].options as { label: string }[]).map(option => option.label)).toEqual(index === 0 ? ['New', 'A', 'B'] : (index === 1 ? ['A', 'New', 'B'] : ['A', 'B', 'New']));
    });

    it('deletes an option body while retaining adjacent option and file notes', () => {
        const result = edit(source, { kind: 'delete-option', path: [0, 'options', 0] });
        expect(result.sourceText).toBe(source.replace(source.slice(source.indexOf('  - "A"'), source.indexOf('  # B direction')), ''));
        expect(result.sourceText).toContain('  # A direction\r\n  # B direction\r\n  - "B"');
        expect(result.sourceText).toContain('# Outside\r\ncall end');
    });

    it('moves complete handwritten option blocks and leading comments using pre-removal indices', () => {
        const first = source.slice(source.indexOf('  # A direction'), source.indexOf('  # B direction'));
        const second = source.slice(source.indexOf('  # B direction'), source.indexOf('# Outside'));
        const result = edit(source, { choicePath: [0], index: 2, kind: 'move-option', path: [0, 'options', 0] });
        expect(result.sourceText).toBe(source.replace(first + second, second + first));
        expect(edit(result.sourceText, { choicePath: [0], index: 0, kind: 'move-option', path: [0, 'options', 1] }).sourceText).toBe(source);
    });

    it.each([0, 1])('keeps same-position option move %i byte-identical', index => {
        expect(edit(source, { choicePath: [0], index, kind: 'move-option', path: [0, 'options', 0] }).sourceText).toBe(source);
    });

    it('moves between writer choices with relative indentation and exact opaque body data', () => {
        const text = 'choice:\n  - "Keep" [labelId="keep"]:\n    choice:\n      - "Nested" [labelId="nested"]:\n  # Move direction\n  - "Move" [id="move", labelId="move.label"]:\n    command { "type":"plugin.data", "options":[{"id":"opaque","commands":[1,  2]}] } # Keep raw\n';
        const result = edit(text, { choicePath: [0, 'options', 0, 'commands', 0], index: 1, kind: 'move-option', path: [0, 'options', 1] });
        expect(result.sourceText).toBe('choice:\n  - "Keep" [labelId="keep"]:\n    choice:\n      - "Nested" [labelId="nested"]:\n      # Move direction\n      - "Move" [id="move", labelId="move.label"]:\n        command { "type":"plugin.data", "options":[{"id":"opaque","commands":[1,  2]}] } # Keep raw\n');
    });

    it('preserves existing JSON option bytes while inserting, deleting and moving at array boundaries', () => {
        const a = '{ "label" : "A", "id":"a", "labelId":"a.label", "commands":[{"type":"plugin.data","payload":[1,  2]}] }';
        const b = '{"label":"B","id":"b","labelId":"b.label"}';
        const c = '{"label":"C","id":"c","labelId":"c.label"}';
        const text = `command {"type":"choice", "custom":{"stay": [1,  2]}, "options":[${a},${b},${c}]} # Keep\n`;
        const moved = edit(text, { choicePath: [0], index: 3, kind: 'move-option', path: [0, 'options', 0] });
        expect(moved.sourceText).toBe(text.replace(`${a},${b},${c}`, `${b},${c},${a}`));
        expect(edit(moved.sourceText, { choicePath: [0], index: 0, kind: 'move-option', path: [0, 'options', 2] }).sourceText).toBe(text);
        expect(edit(text, { kind: 'delete-option', path: [0, 'options', 1] }).sourceText).toBe(text.replace(`${a},${b},${c}`, `${a},${c}`));
        const added = { id: 'new', label: 'New', labelId: 'new.label' };
        expect(edit(text, { choicePath: [0], index: 1, kind: 'insert-option', option: added }).sourceText).toBe(text.replace(`${a},${b}`, `${a},${JSON.stringify(added)},${b}`));
    });

    it('allows empty raw JSON choices and final raw option removal', () => {
        const text = 'command { "type":"choice", "options": [  ] }\n';
        const result = edit(text, { choicePath: [0], index: 0, kind: 'insert-option', option: { label: 'New', labelId: 'new' } });
        expect(result.sourceText).toBe(text.replace('[  ]', '[{"label":"New","labelId":"new"}  ]'));
        expect(edit(result.sourceText, { kind: 'delete-option', path: [0, 'options', 0] }).sourceText).toBe(text);
    });

    it('moves raw option objects between known raw choices without normalizing either object', () => {
        const a = '{ "label":"A", "labelId":"a", "commands":[{"type":"call","name":"next"}] }';
        const text = `command {"type":"choice","options":[${a}]}\ncommand {"type":"choice","options":[]}\n`;
        expect(edit(text, { choicePath: [1], index: 0, kind: 'move-option', path: [0, 'options', 0] }).sourceText).toBe(`command {"type":"choice","options":[]}\ncommand {"type":"choice","options":[${a}]}\n`);
    });

    it('supports raw choice options nested within a JSON command collection', () => {
        const text = 'command {"type":"block","commands":[{"type":"choice","options":[{"label":"A","labelId":"a"},{"label":"B","labelId":"b"}]}]}\n';
        expect(edit(text, { choicePath: [0, 'commands', 0], index: 2, kind: 'move-option', path: [0, 'commands', 0, 'options', 0] }).sourceText).toBe(text.replace('"label":"A","labelId":"a"},{"label":"B","labelId":"b"', '"label":"B","labelId":"b"},{"label":"A","labelId":"a"'));
    });

    it('adds an EOF line boundary when appending to a writer option without a newline', () => {
        const text = 'choice:\n  - "A" [labelId="a"]:\n  - "B" [labelId="b"]:';
        expect(edit(text, { choicePath: [0], index: 2, kind: 'insert-option', option: { label: 'New', labelId: 'new' } }).sourceText).toBe(text + '\n  - "New" [labelId="new"]:\n');
    });

    it('refuses the final sugared option deletion and moving an option into its descendants', () => {
        expect(() => edit('choice:\n  - "Only" [labelId="only"]:\n', { kind: 'delete-option', path: [0, 'options', 0] })).toThrow('at least one option');
        const text = 'choice:\n  - "A" [labelId="a"]:\n    choice:\n      - "Nested" [labelId="nested"]:\n  - "B" [labelId="b"]:\n';
        expect(() => edit(text, { choicePath: [0, 'options', 0, 'commands', 0], index: 0, kind: 'move-option', path: [0, 'options', 0] })).toThrow('descendant');
    });

    it('refuses opaque apparent options, duplicate array keys and cross-notation moves', () => {
        const option = { label: 'New', labelId: 'new' };
        expect(() => edit('command {"type":"plugin.data","payload":{"type":"choice","options":[]}}\n', { choicePath: [0, 'payload'], index: 0, kind: 'insert-option', option })).toThrow('opaque');
        expect(() => edit('command {"type":"choice","options":[],"options":[]}\n', { choicePath: [0], index: 0, kind: 'insert-option', option })).toThrow('ambiguous');
        expect(() => edit(source + 'command {"type":"choice","options":[]}\n', { choicePath: [2], index: 0, kind: 'move-option', path: [0, 'options', 0] })).toThrow('explicit source conversion');
    });

    it.each([-1, 3, 0.5, Number.NaN])('refuses invalid original option boundary %s', index => {
        expect(() => edit(source, { choicePath: [0], index, kind: 'insert-option', option: { label: 'New' } })).toThrow('outside');
    });
});
