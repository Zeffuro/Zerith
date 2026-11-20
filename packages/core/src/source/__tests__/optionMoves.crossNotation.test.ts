import { describe, expect, it } from 'vitest';

import type { SourceEdit, SourceEditResult } from '../editTypes';

import { parseSceneSource } from '../sceneSource';
import { editSceneSource } from '../sourceEdits';

const token = String.raw`{ "label":"A \u0041\\🐈", "id":"stable.option", "labelId":"stable.label", "commands":[{"type":"dialogue","speaker":"aria","text":"Voiced","lineId":"stable.line","voice":"v.ogg"}], "opaque":{"type":"choice","options":[{"id":"opaque","commands":[1,  2]}],"escaped":"\u0041\\#"} }`;
const first = '{"label":"First","id":"first","labelId":"first.label"}';
const last = '{"label":"Last","id":"last","labelId":"last.label"}';
const keep = '  - "Keep" [id="keep",labelId="keep.label"]:\n';

function edit(text: string, intent: SourceEdit): Extract<SourceEditResult, { success: true }> {
    const result = editSceneSource(parsed(text).document, [intent]);
    if (!result.success) throw new Error(result.error);
    return result;
}

function parsed(text: string) {
    const result = parseSceneSource(text, { format: 'zerith', path: 'chapter.zerith' });
    if (!result.success) throw new Error(JSON.stringify(result.diagnostics));
    return result;
}

describe('raw option writer representation', () => {
    it('maps whole options, choice labels and actual bodies without promoting opaque plugin payloads', () => {
        const source = 'choice [id="route"]:\n  - option ' + token + '\n';
        const result = parsed(source);
        expect((result.scene.commands[0].options as unknown[])[0]).toEqual(JSON.parse(token));
        const option = result.document.mappings.find(mapping => mapping.kind === 'field' && JSON.stringify(mapping.path) === '[0,"options",0]')!;
        expect(source.slice(option.span.start.offset, option.span.end.offset)).toBe(token);
        expect(result.document.mappings.find(mapping => mapping.kind === 'choice-label')?.path).toEqual([0, 'options', 0, 'label']);
        expect(result.document.mappings.filter(mapping => mapping.kind === 'command').map(mapping => mapping.path)).toEqual([[0], [0, 'options', 0, 'commands', 0]]);
        expect(result.document.mappings.some(mapping => mapping.kind === 'command' && mapping.path.includes('opaque'))).toBe(false);
    });

    it('preserves source metadata, ordinary sugared options and unknown raw option fields together', () => {
        const source = '# Direction\r\nscene chapter\r\nnamespace story.chapter\r\nchoice [id="route",custom={"keep":[1,  2]}]:\r\n' + keep.replaceAll('\n', '\r\n') + '  - option ' + token + '\r\n';
        const result = parsed(source);
        expect(result.scene).toMatchObject({ id: 'chapter', localeNamespace: 'story.chapter' });
        expect(result.scene.commands[0]).toMatchObject({ custom: { keep: [1, 2] }, options: [{ label: 'Keep' }, JSON.parse(token)] });
        expect(result.document.sourceText).toBe(source);
    });

    it('edits fields inside a raw option and adds a missing commands array as JSON', () => {
        const source = 'choice:\n  - option { "label":"Old", "labelId":"same", "unknown":{"keep":[1,  2]} }\n';
        const label = edit(source, { kind: 'set-field', path: [0, 'options', 0, 'label'], value: 'New 🐈' });
        expect(label.sourceText).toBe(source.replace('"Old"', '"New 🐈"'));
        const inserted = edit(source, { command: { name: 'next', type: 'call' }, index: 0, kind: 'insert-command', parentPath: [0, 'options', 0, 'commands'] });
        expect(inserted.sourceText).toBe(source.replace('"unknown":{"keep":[1,  2]}', '"unknown":{"keep":[1,  2]}, "commands": [{"name":"next","type":"call"}]'));
    });

    it('exposes the actual raw option commands array for exact command transport', () => {
        const option = '{ "label":"Raw", "labelId":"raw", "commands":[  ], "opaque":{"commands":[1,  2]} }';
        const command = '{ "type":"plugin.raw", "id":"same", "opaque":{"lineId":"not-a-line"} }';
        const source = 'choice:\n  - option ' + option + '\ncommand ' + command + '\n';
        const result = edit(source, { index: 0, kind: 'move-command', parentPath: [0, 'options', 0, 'commands'], path: [1] });
        expect(result.sourceText).toBe('choice:\n  - option ' + option.replace('[  ]', '[' + command + '  ]') + '\n');
    });

    it.each([
        '{}', '[]', 'null', '{"label":1}', '{"label":"x","commands":{}}',
        '{"label":"x","commands":[null]}', '{"label":"x"}:', '{"label":"x"} trailing',
    ])('refuses malformed or unsafe raw option shape %s', object => {
        expect(parseSceneSource('choice:\n  - option ' + object + '\n', { format: 'zerith' }).success).toBe(false);
    });

    it('does not accept an external sugared body after a complete raw option object', () => {
        expect(parseSceneSource('choice:\n  - option {"label":"Raw","labelId":"raw"}\n    call detached\n', { format: 'zerith' }).success).toBe(false);
        expect(parseSceneSource('choice:\n  - option\t{"label":"Raw"}\n', { format: 'zerith' }).success).toBe(false);
    });
});

describe('exact-token option moves between writer and JSON choices', () => {
    it.each([0, 1, 2])('wraps original raw option boundary %i while preserving neighboring objects', index => {
        const values = [first, last];
        values.splice(index, 0, token);
        const source = 'command {"type":"choice","options":[' + values.join(',') + ']} # Owner\nchoice:\n' + keep;
        const result = edit(source, { choicePath: [1], index: 1, kind: 'move-option', path: [0, 'options', index] });
        expect(result.sourceText).toBe('command {"type":"choice","options":[' + first + ',' + last + ']} # Owner\nchoice:\n' + keep + '  - option ' + token + '\n');
        expect((result.scene.commands[1].options as unknown[])[1]).toEqual(JSON.parse(token));
    });

    it.each([0, 1, 2])('unwraps a comment-free raw option into original JSON boundary %i', index => {
        const values = [first, last];
        values.splice(index, 0, token);
        const source = 'command {"type":"choice","options":[' + first + ',' + last + ']}\nchoice:\n' + keep + '  - option   ' + token + '  \n';
        const result = edit(source, { choicePath: [0], index, kind: 'move-option', path: [1, 'options', 1] });
        expect(result.sourceText).toBe('command {"type":"choice","options":[' + values.join(',') + ']}\nchoice:\n' + keep);
    });

    it.each([' ', '  ', ' \t', ' \t '])('unwraps parser-supported raw-option wrapper spacing %j', whitespace => {
        const source = 'command {"type":"choice","options":[]}\nchoice:\n' + keep + '  - option' + whitespace + token + '\n';
        const result = edit(source, { choicePath: [0], index: 0, kind: 'move-option', path: [1, 'options', 1] });
        expect(result.sourceText).toBe('command {"type":"choice","options":[' + token + ']}\nchoice:\n' + keep);
    });

    it('round-trips mixed-newline multiline JSON tokens without changing a byte inside them', () => {
        const multiline = '{\r\n "label":"Multiline",\n "id":"same", "labelId":"same.label",\r\n "commands":[{"type":"call","name":"next"}], "unknown":{"escaped":"\\u0041","keep":[1,  2]}\r\n}';
        const source = 'command {"type":"choice","options":[' + multiline + ']}\r\nchoice:\r\n' + keep.replaceAll('\n', '\r\n');
        const wrapped = edit(source, { choicePath: [1], index: 1, kind: 'move-option', path: [0, 'options', 0] });
        expect(wrapped.sourceText).toBe('command {"type":"choice","options":[]}\r\nchoice:\r\n' + keep.replaceAll('\n', '\r\n') + '  - option ' + multiline + '\r\n');
        expect(edit(wrapped.sourceText, { choicePath: [0], index: 0, kind: 'move-option', path: [1, 'options', 1] }).sourceText).toBe(source);
    });

    it('moves raw writer wrappers between indent levels without changing their multiline token or comments', () => {
        const multiline = '{\n"label":"Raw", "labelId":"raw",\n"commands":[{"type":"plugin.data","opaque":{"commands":[1,  2]}}]\n}';
        const source = 'choice:\n  - "Parent" [labelId="parent"]:\n    choice:\n      - "Child" [labelId="child"]:\n  # Raw direction\n  - option ' + multiline + ' # Keep\n';
        const result = edit(source, { choicePath: [0, 'options', 0, 'commands', 0], index: 1, kind: 'move-option', path: [0, 'options', 1] });
        expect(result.sourceText).toBe('choice:\n  - "Parent" [labelId="parent"]:\n    choice:\n      - "Child" [labelId="child"]:\n      # Raw direction\n      - option ' + multiline + ' # Keep\n');
    });

    it.each([
        '# Attached\n  - option ' + token + '\n',
        '- option ' + token + ' # Attached\n',
        '- option {\n"label":"Raw","labelId":"raw"\n} # Attached\n',
    ])('refuses unwrap that detaches authored wrapper comments: %s', raw => {
        const wrapper = '  ' + raw;
        const source = 'command {"type":"choice","options":[]}\nchoice:\n' + keep + wrapper;
        const result = editSceneSource(parsed(source).document, [{ choicePath: [0], index: 0, kind: 'move-option', path: [1, 'options', 1] }]);
        expect(result.success).toBe(false);
        if (!result.success) expect(result.error).toContain('detach comments');
        expect(result).not.toHaveProperty('sourceText');
    });

    it('keeps detached notes, owner comments and destination option directions attached', () => {
        const source = 'command {"type":"choice","options":[' + token + ']} # Owner\nchoice:\n  # Keep direction\n' + keep;
        const result = edit(source, { choicePath: [1], index: 0, kind: 'move-option', path: [0, 'options', 0] });
        expect(result.sourceText).toBe('command {"type":"choice","options":[]} # Owner\nchoice:\n  - option ' + token + '\n  # Keep direction\n' + keep);
    });

    it('refuses final writer option removal even when its complete representation is raw', () => {
        const source = 'command {"type":"choice","options":[]}\nchoice:\n  - option ' + token + '\n';
        const result = editSceneSource(parsed(source).document, [{ choicePath: [0], index: 0, kind: 'move-option', path: [1, 'options', 0] }]);
        expect(result.success).toBe(false);
        if (!result.success) expect(result.error).toContain('at least one option');
    });

    it('refuses sugared conversion, descendant moves, ambiguous arrays and opaque apparent choices', () => {
        const cases: { intent: SourceEdit; text: string }[] = [
            { intent: { choicePath: [0], index: 0, kind: 'move-option', path: [1, 'options', 0] }, text: 'command {"type":"choice","options":[]}\nchoice:\n' + keep + '  - "Other" [labelId="other"]:\n' },
            { intent: { choicePath: [0, 'options', 0, 'commands', 0], index: 0, kind: 'move-option', path: [0, 'options', 0] }, text: 'choice:\n  - option {"label":"Raw","labelId":"raw","commands":[{"type":"choice","options":[]}]}\n' + keep },
            { intent: { choicePath: [0], index: 0, kind: 'move-option', path: [1, 'options', 1] }, text: 'command {"type":"choice","options":[],"options":[]}\nchoice:\n' + keep + '  - option ' + token + '\n' },
            { intent: { choicePath: [1], index: 0, kind: 'move-option', path: [0, 'options', 0] }, text: 'command {"type":"choice","options":[' + token + '],"options":[' + token + ']}\nchoice:\n' + keep },
            { intent: { choicePath: [0, 'opaque'], index: 0, kind: 'move-option', path: [1, 'options', 1] }, text: 'command {"type":"plugin.owner","opaque":{"type":"choice","options":[]}}\nchoice:\n' + keep + '  - option ' + token + '\n' },
            { intent: { choicePath: [1], index: 0, kind: 'move-option', path: [0, 'opaque', 'options', 0] }, text: 'command {"type":"plugin.owner","opaque":{"type":"choice","options":[' + token + ']}}\nchoice:\n' + keep },
        ];
        for (const { intent, text } of cases) {
            const result = editSceneSource(parsed(text).document, [intent]);
            expect(result.success).toBe(false);
            expect(result).not.toHaveProperty('sourceText');
        }
    });

    it('refuses overlapping edits involving a removed source choice', () => {
        const source = 'command {"type":"choice","options":[' + token + ']}\nchoice:\n' + keep;
        const result = editSceneSource(parsed(source).document, [
            { choicePath: [1], index: 0, kind: 'move-option', path: [0, 'options', 0] },
            { kind: 'delete-command', path: [0] },
        ]);
        expect(result.success).toBe(false);
        if (!result.success) expect(result.error).toContain('overlap');
    });
});
