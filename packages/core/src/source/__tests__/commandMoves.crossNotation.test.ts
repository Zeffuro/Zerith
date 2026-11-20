import { describe, expect, it } from 'vitest';

import type { SourceEdit, SourceEditResult } from '../editTypes';

import { parseSceneSource } from '../sceneSource';
import { editSceneSource } from '../sourceEdits';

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

const token = String.raw`{ "type":"plugin.raw", "lineId":"stable.🐈", "opaque":{"type":"if","onTrue":[1,  2],"escaped":"\u0041\\#"} }`;
const first = '{"type":"call","name":"first"}';
const last = '{"type":"call","name":"last"}';

describe('exact-token command moves between writer and JSON collections', () => {
    it('wraps an original object without changing IDs, escapes or opaque apparent command fields', () => {
        const source = `# File note\r\nscene chapter\r\ncommand { "type":"block", "commands":[${token}] } # Owner note\r\n`;
        const result = edit(source, { index: 1, kind: 'move-command', parentPath: [], path: [0, 'commands', 0] });
        expect(result.sourceText).toBe(`# File note\r\nscene chapter\r\ncommand { "type":"block", "commands":[] } # Owner note\r\ncommand ${token}\r\n`);
        expect(result.scene.commands[1]).toEqual(JSON.parse(token));
    });

    it.each([0, 1, 2])('removes the original JSON item at boundary %i while preserving neighbor objects', index => {
        const values = [first, last];
        values.splice(index, 0, token);
        const source = `command {"type":"block","commands":[${values.join(',')}]}\n`;
        const result = edit(source, { index: 1, kind: 'move-command', parentPath: [], path: [0, 'commands', index] });
        expect(result.sourceText).toBe(`command {"type":"block","commands":[${first},${last}]}\ncommand ${token}\n`);
    });

    it.each([0, 1, 2])('unwraps a comment-free raw command at original JSON insertion boundary %i', index => {
        const values = [first, last];
        values.splice(index, 0, token);
        const source = `command {"type":"block","commands":[${first},${last}]}\ncommand   ${token}  \n`;
        const result = edit(source, { index, kind: 'move-command', parentPath: [0, 'commands'], path: [1] });
        expect(result.sourceText).toBe(`command {"type":"block","commands":[${values.join(',')}]}\n`);
    });

    it.each([' ', '  ', ' \t', ' \t '])('unwraps the exact object with parser-supported wrapper spacing %j', whitespace => {
        const source = `command {"type":"block","commands":[]}\r\ncommand${whitespace}${token}\r\n`;
        const result = edit(source, { index: 0, kind: 'move-command', parentPath: [0, 'commands'], path: [1] });
        expect(result.sourceText).toBe(`command {"type":"block","commands":[${token}]}\r\n`);
    });

    it('does not broaden raw command grammar to a bare tab after the keyword', () => {
        const result = parseSceneSource(`command\t${token}\n`, { format: 'zerith' });
        expect(result.success).toBe(false);
    });

    it('continues rejecting tabs in writer block indentation', () => {
        const result = parseSceneSource(`if enabled == true:\n\tcommand ${token}\n`, { format: 'zerith' });
        expect(result.success).toBe(false);
        expect(result.diagnostics.some(issue => issue.code === 'indent-tabs')).toBe(true);
    });

    it('keeps every multiline JSON byte when wrapping inside an empty writer body', () => {
        const multiline = `{\r\n "type":"plugin.multiline",\r\n "lineId":"same", "payload":{"message":"🐈 # literal", "keep":[1,  2]}\r\n}`;
        const source = `command {"type":"block","commands":[${multiline}]}\r\nif enabled == true:\r\n`;
        const result = edit(source, { index: 0, kind: 'move-command', parentPath: [1, 'onTrue'], path: [0, 'commands', 0] });
        expect(result.sourceText).toBe(`command {"type":"block","commands":[]}\r\nif enabled == true:\r\n    command ${multiline}\r\n`);
        expect(result.scene.commands[1].onTrue).toEqual([JSON.parse(multiline)]);
    });

    it('unwraps a multiline raw object into an empty array without changing interior indentation or mixed newlines', () => {
        const multiline = `{\r\n   "type":"plugin.multiline",\n "payload":{"escaped":"\\u0041", "literal":"🐈 #"}\r\n}`;
        const source = `command { "type":"block", "commands":[  ] }\r\ncommand ${multiline}\r\n`;
        const result = edit(source, { index: 0, kind: 'move-command', parentPath: [0, 'commands'], path: [1] });
        expect(result.sourceText).toBe(`command { "type":"block", "commands":[${multiline}  ] }\r\n`);
        expect((result.scene.commands[0].commands as unknown[])[0]).toEqual(JSON.parse(multiline));
    });

    it('inserts before the destination command’s attached comments and leaves those comments attached', () => {
        const source = `command {"type":"block","commands":[${token}]}\nif enabled == true:\n  # Keep with call\n  call finish # Keep inline\n`;
        const result = edit(source, { index: 0, kind: 'move-command', parentPath: [1, 'onTrue'], path: [0, 'commands', 0] });
        expect(result.sourceText).toBe(`command {"type":"block","commands":[]}\nif enabled == true:\n  command ${token}\n  # Keep with call\n  call finish # Keep inline\n`);
    });

    it('uses the existing safe absent-else header insertion when the destination belongs to a writer if', () => {
        const source = `command {"type":"block","commands":[${token}]}\nif enabled == true:\n  call yes\n`;
        const result = edit(source, { index: 0, kind: 'move-command', parentPath: [1, 'onFalse'], path: [0, 'commands', 0] });
        expect(result.sourceText).toBe(`command {"type":"block","commands":[]}\nif enabled == true:\n  call yes\nelse:\n  command ${token}\n`);
    });

    it.each([
        `# Attached leading note\ncommand ${token}\n`,
        `command ${token} # Attached trailing note\n`,
        `command {\n "type":"plugin.raw"\n} # Attached multiline note\n`,
    ])('refuses raw unwrap when it would detach authored comments: %s', raw => {
        const source = `command {"type":"block","commands":[]}\n${raw}`;
        const result = editSceneSource(parsed(source).document, [{ index: 0, kind: 'move-command', parentPath: [0, 'commands'], path: [1] }]);
        expect(result.success).toBe(false);
        if (!result.success) expect(result.error).toContain('detach comments');
        expect(result).not.toHaveProperty('sourceText');
    });

    it('keeps detached notes and neighboring raw owner comments when unwrapping', () => {
        const source = `command {"type":"block","commands":[]} # Owner\n# Detached note\n\ncommand ${token}\n# Next command note\ncall finish\n`;
        const result = edit(source, { index: 0, kind: 'move-command', parentPath: [0, 'commands'], path: [1] });
        expect(result.sourceText).toBe(`command {"type":"block","commands":[${token}]} # Owner\n# Detached note\n\n# Next command note\ncall finish\n`);
    });

    it('can undo an exact-token round trip through the opposite notation', () => {
        const source = `command {"type":"block","commands":[${token}]}\r\n`;
        const wrapped = edit(source, { index: 1, kind: 'move-command', parentPath: [], path: [0, 'commands', 0] });
        const inverse = edit(wrapped.sourceText, { index: 0, kind: 'move-command', parentPath: [0, 'commands'], path: [1] });
        expect(inverse.sourceText).toBe(source);
    });

    it('preserves same-notation writer moves with attached comments', () => {
        const source = `# Move with wrapper\ncommand ${token} # Keep trailing\nif enabled == true:\n  call finish\n`;
        const result = edit(source, { index: 1, kind: 'move-command', parentPath: [1, 'onTrue'], path: [0] });
        expect(result.sourceText).toBe(`if enabled == true:\n  call finish\n  # Move with wrapper\n  command ${token} # Keep trailing\n`);
    });

    it.each([
        `aria: "Sugared" [lineId="same"]\ncommand {"type":"block","commands":[]}\n`,
        `choice:\n  - "Sugared" [id="option",labelId="label"]:\ncommand {"type":"block","commands":[]}\n`,
    ])('continues refusing sugared writer-to-JSON conversions: %s', source => {
        const result = editSceneSource(parsed(source).document, [{ index: 0, kind: 'move-command', parentPath: [1, 'commands'], path: [0] }]);
        expect(result.success).toBe(false);
        if (!result.success) expect(result.error).toContain('explicit source conversion');
    });

    it('refuses missing raw containers, ambiguous destinations, descendant moves and opaque fake collections', () => {
        const cases: { intent: SourceEdit; source: string }[] = [
            { intent: { index: 0, kind: 'move-command', parentPath: [1, 'onTrue'], path: [0] }, source: `command ${token}\ncommand {"type":"if","key":"enabled"}\n` },
            { intent: { index: 0, kind: 'move-command', parentPath: [1, 'commands'], path: [0] }, source: `command ${token}\ncommand {"type":"block","commands":[],"commands":[]}\n` },
            { intent: { index: 0, kind: 'move-command', parentPath: [0, 'commands', 0, 'commands'], path: [0] }, source: 'command {"type":"block","commands":[{"type":"block","commands":[]}]}\n' },
            { intent: { index: 0, kind: 'move-command', parentPath: [1, 'opaque', 'commands'], path: [0] }, source: `command ${token}\ncommand {"type":"plugin.owner","opaque":{"commands":[]}}\n` },
        ];
        for (const { intent, source } of cases) {
            const result = editSceneSource(parsed(source).document, [intent]);
            expect(result.success).toBe(false);
            expect(result).not.toHaveProperty('sourceText');
        }
    });

    it('refuses overlapping source edits when a cross-notation move shares a deleted ancestor', () => {
        const source = `command {"type":"block","commands":[${token}]}\n`;
        const result = editSceneSource(parsed(source).document, [
            { index: 1, kind: 'move-command', parentPath: [], path: [0, 'commands', 0] },
            { kind: 'delete-command', path: [0] },
        ]);
        expect(result.success).toBe(false);
        if (!result.success) expect(result.error).toContain('overlap');
        expect(result).not.toHaveProperty('sourceText');
    });
});
