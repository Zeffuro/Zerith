import { describe, expect, it, vi } from 'vitest';

import type { BaseCommand } from '../../types/Commands';
import type { SourceEdit, SourceEditResult } from '../editTypes';

import { parseSceneSource } from '../sceneSource';
import { editSceneSource } from '../sourceEdits';
import { materializeSceneSourceIds } from '../sourceIds';

function edited(text: string, edits: SourceEdit[]): Extract<SourceEditResult, { success: true }> {
    const result = editSceneSource(parsed(text).document, edits);
    if (!result.success) throw new Error(result.error);
    return result;
}

function parsed(text: string) {
    const result = parseSceneSource(text, { format: 'zerith', path: 'chapter.zerith' });
    if (!result.success) throw new Error(JSON.stringify(result.diagnostics));
    return result;
}

const dialogue = (id: string, text = id): BaseCommand => ({ lineId: id, speaker: 'aria', text, type: 'dialogue' });

describe('lossless source field transactions', () => {
    it('adds missing attributes together without touching spacing, comments, escapes or unknown attributes', () => {
        const source = String.raw`aria:   "\u0041"   [lineId="stable", custom={"unknown":[1,2]} ] # direction` + '\r\n';
        const result = edited(source, [
            { kind: 'set-field', path: [0, 'instant'], value: true },
            { kind: 'set-field', path: [0, 'voice'], value: { assetUrl: 'voice.ogg' } },
            { kind: 'set-field', path: [0, 'text'], value: 'A' },
        ]);
        expect(result.sourceText).toBe(source.replace('{"unknown":[1,2]}', '{"unknown":[1,2]}, instant=true, voice={"assetUrl":"voice.ogg"}'));
        expect(result.scene.commands[0]).toMatchObject({ custom: { unknown: [1, 2] }, instant: true, lineId: 'stable', voice: { assetUrl: 'voice.ogg' } });
        expect(result.document.sourceText).toBe(result.sourceText);
    });

    it('adds attributes to plain dialogue, empty attribute lists, choices and options', () => {
        const source = 'aria: "Hi"\nchoice []:\n  - "Yes":\n';
        const result = edited(source, [
            { kind: 'set-field', path: [0, 'lineId'], value: 'hello' },
            { kind: 'set-field', path: [1, 'id'], value: 'route' },
            { kind: 'set-field', path: [1, 'options', 0, 'labelId'], value: 'yes' },
        ]);
        expect(result.sourceText).toBe('aria: "Hi" [lineId="hello"]\nchoice [id="route"]:\n  - "Yes" [labelId="yes"]:\n');
    });

    it('unsets optional attributes while retaining unaffected raw values and comments', () => {
        const source = 'aria: "Hi" [instant=true, custom={"preserve": [1,  2]}, voice="v.ogg", lineId="hello"] # note\n';
        const result = edited(source, [
            { kind: 'unset-field', path: [0, 'instant'] },
            { kind: 'unset-field', path: [0, 'voice'] },
            { kind: 'unset-field', path: [0, 'lineId'] },
        ]);
        expect(result.sourceText).toBe('aria: "Hi" [custom={"preserve": [1,  2]}] # note\n');
        expect(edited('aria: "Hi" [instant=true]\n', [{ kind: 'unset-field', path: [0, 'instant'] }]).sourceText).toBe('aria: "Hi" \n');
    });

    it('changes scalar raw fields and adds/unsets raw properties without rewriting unknown JSON', () => {
        const source = 'command { "type" : "dialogue", "speaker":"a", "text":"Hi", "custom": {"keep": [1,  2]} } # raw\n';
        const result = edited(source, [
            { kind: 'set-field', path: [0, 'lineId'], value: 'hello' },
            { kind: 'set-field', path: [0, 'speaker'], value: 'b' },
        ]);
        expect(result.sourceText).toBe(source.replace('"speaker":"a"', '"speaker":"b"').replace('{"keep": [1,  2]}', '{"keep": [1,  2]}, "lineId": "hello"'));
        const removed = editSceneSource(result.document, [{ kind: 'unset-field', path: [0, 'lineId'] }]);
        expect(removed.success).toBe(true);
        if (removed.success) expect(removed.sourceText).toBe(source.replace('"speaker":"a"', '"speaker":"b"'));
    });

    it('handles quoted speaker transitions and an initially unnamed narrator', () => {
        expect(edited('aria: "Hi" [lineId="hi"]\n', [{ kind: 'set-field', path: [0, 'speaker'], value: 'Dr: Aria' }]).sourceText).toBe('"Dr: Aria": "Hi" [lineId="hi"]\n');
        expect(edited('if flag == true:\n  : "Hi"\n', [{ kind: 'set-field', path: [0, 'onTrue', 0, 'speaker'], value: 'Aria' }]).scene.commands[0].onTrue).toEqual([{ speaker: 'Aria', text: 'Hi', type: 'dialogue' }]);
    });

    it('changes comparison and assignment operators without rewriting surrounding tokens', () => {
        const source = 'if score  >=  2:\n  set score  +=  1 # keep\n';
        const result = edited(source, [
            { kind: 'set-field', path: [0, 'op'], value: 'lt' },
            { kind: 'set-field', path: [0, 'onTrue', 0, 'op'], value: 'sub' },
        ]);
        expect(result.sourceText).toBe('if score  <  2:\n  set score  -=  1 # keep\n');
    });

    it('keeps no-op transactions byte-identical', () => {
        const source = '# note\r\nscene chapter\r\n\r\naria: "Hi" [lineId="hi"]';
        expect(edited(source, []).sourceText).toBe(source);
        expect(edited(source, [{ kind: 'unset-field', path: [0, 'voice'] }]).sourceText).toBe(source);
        expect(edited(source, [{ index: 0, kind: 'move-command', parentPath: [], path: [0] }]).sourceText).toBe(source);
        expect(edited(source, [{ index: 1, kind: 'move-command', parentPath: [], path: [0] }]).sourceText).toBe(source);
    });

    it('rejects stale, invalid, JSON and overlapping transactions without a partial result', () => {
        const document = parsed('aria: "Hi" [lineId="hi"]\n').document;
        const cases = [
            editSceneSource(document, [], `${document.sourceText}\n`),
            editSceneSource(document, [{ kind: 'set-field', path: [0, 'text'], value: 7 }]),
            editSceneSource(document, [{ kind: 'delete-command', path: [0] }, { kind: 'set-field', path: [0, 'text'], value: 'Other' }]),
            editSceneSource(document, [{ kind: 'unset-field', path: [0, 'text'] }]),
            editSceneSource(parsed('command {"type":"plugin.data","payload":{"keep":1}}').document, [{ kind: 'set-field', path: [0, 'payload'], value: { changed: 2 } }]),
            editSceneSource(parsed('command {"type":"plugin.data","payload":{"keep":1}}').document, [{ kind: 'set-field', path: [0], value: { name: 'replacement', type: 'call' } }]),
            editSceneSource({ ...document, format: 'json' }, []),
        ];
        for (const result of cases) {
            expect(result.success).toBe(false);
            expect(result).not.toHaveProperty('sourceText');
        }
    });
});

describe('structural command source transactions', () => {
    it('inserts into empty if bodies, absent else blocks and empty choice option bodies', () => {
        const source = 'scene chapter\r\nif flag == true:\r\nchoice:\r\n  - "Yes" [labelId="yes"]:\r\n';
        const result = edited(source, [
            { command: dialogue('yes-line'), index: 0, kind: 'insert-command', parentPath: [1, 'options', 0, 'commands'] },
            { command: dialogue('true-line'), index: 0, kind: 'insert-command', parentPath: [0, 'onTrue'] },
            { command: dialogue('false-line'), index: 0, kind: 'insert-command', parentPath: [0, 'onFalse'] },
        ]);
        expect(result.sourceText).toBe('scene chapter\r\nif flag == true:\r\n  aria: "true-line" [lineId="true-line"]\r\nelse:\r\n  aria: "false-line" [lineId="false-line"]\r\nchoice:\r\n  - "Yes" [labelId="yes"]:\r\n    aria: "yes-line" [lineId="yes-line"]\r\n');
    });

    it('orders empty body/else/sibling insertions by structure regardless of input intent order', () => {
        const result = edited('if flag == true:\n', [
            { command: { name: 'sibling', type: 'call' }, index: 1, kind: 'insert-command', parentPath: [] },
            { command: { name: 'false', type: 'call' }, index: 0, kind: 'insert-command', parentPath: [0, 'onFalse'] },
            { command: { name: 'true', type: 'call' }, index: 0, kind: 'insert-command', parentPath: [0, 'onTrue'] },
        ]);
        expect(result.sourceText).toBe('if flag == true:\n    call true\nelse:\n    call false\ncall sibling\n');
    });

    it('inserts at original list boundaries while preserving root directives and file notes', () => {
        const source = '# File note\nscene chapter\nnamespace scene.chapter\n\n# First line\naria: "A" [lineId="a"]\n# Last line\naria: "B" [lineId="b"]\n';
        const result = edited(source, [{ command: dialogue('new'), index: 1, kind: 'insert-command', parentPath: [] }]);
        expect(result.sourceText).toBe(source.replace('# Last line', 'aria: "new" [lineId="new"]\n# Last line'));
        expect(edited('scene chapter', [{ command: dialogue('new'), index: 0, kind: 'insert-command', parentPath: [] }]).sourceText).toBe('scene chapter\naria: "new" [lineId="new"]\n');
    });

    it('prints inserted unnamed narrator dialogue with the supported bare narrator syntax', () => {
        const result = edited('aria: "Old" [lineId="stable"]\n', [{ command: { lineId: 'n', speaker: '', text: 'Narration', type: 'dialogue' }, index: 1, kind: 'insert-command', parentPath: [] }]);
        expect(result.sourceText).toBe('aria: "Old" [lineId="stable"]\n: "Narration" [lineId="n"]\n');
        expect(result.scene.commands[1]).toEqual({ lineId: 'n', speaker: '', text: 'Narration', type: 'dialogue' });
    });

    it('deletes explicit block contents but retains leading and trailing notes', () => {
        const source = '# Keep leading note\nif flag == true:\n  # Delete block note\n  aria: "A" [lineId="a"]\n\n# Keep trailing note\naria: "B" [lineId="b"]\n';
        const result = edited(source, [{ kind: 'delete-command', path: [0] }]);
        expect(result.sourceText).toBe('# Keep leading note\n\n# Keep trailing note\naria: "B" [lineId="b"]\n');
        expect(edited('if flag == true:\n  # Empty body note\n\n# Keep outside\ncall next\n', [{ kind: 'delete-command', path: [0] }]).sourceText).toBe('\n# Keep outside\ncall next\n');
    });

    it('moves adjacent leading comments and preserves IDs with exact inverse source moves', () => {
        const source = 'scene chapter\n\n# A note\naria: "A" [lineId="a", custom={"keep": [1,  2]}]\n# B note\naria: "B" [lineId="b"]\n';
        const result = edited(source, [{ index: 2, kind: 'move-command', parentPath: [], path: [0] }]);
        expect(result.sourceText).toBe('scene chapter\n\n# B note\naria: "B" [lineId="b"]\n# A note\naria: "A" [lineId="a", custom={"keep": [1,  2]}]\n');
        const inverse = editSceneSource(result.document, [{ index: 0, kind: 'move-command', parentPath: [], path: [1] }]);
        expect(inverse.success && inverse.sourceText).toBe(source);
    });

    it('moves whole unknown raw commands into nested writer blocks with relative indentation', () => {
        const source = '# Sparkle direction\ncommand { "type":"plugin.sparkle", "payload":{"type":"if","onTrue":[1,2]} } # payload\nif flag == true:\n  aria: "A" [lineId="a"]\n';
        const result = edited(source, [{ index: 1, kind: 'move-command', parentPath: [1, 'onTrue'], path: [0] }]);
        expect(result.sourceText).toBe('if flag == true:\n  aria: "A" [lineId="a"]\n  # Sparkle direction\n  command { "type":"plugin.sparkle", "payload":{"type":"if","onTrue":[1,2]} } # payload\n');
        expect(result.scene.commands[0].onTrue).toEqual([dialogue('a', 'A'), { payload: { onTrue: [1, 2], type: 'if' }, type: 'plugin.sparkle' }]);
    });

    it('moves an existing command into a previously absent else block', () => {
        const source = 'if flag == true:\n  call yes\n# Direction\naria: "Move" [lineId="stable"]\n';
        const result = edited(source, [{ index: 0, kind: 'move-command', parentPath: [0, 'onFalse'], path: [1] }]);
        expect(result.sourceText).toBe('if flag == true:\n  call yes\nelse:\n  # Direction\n  aria: "Move" [lineId="stable"]\n');
    });

    it('edits known raw JSON command arrays and adds a missing collection without rewriting other fields', () => {
        const source = 'command { "type":"if", "key":"flag", "custom":{"keep": [1,  2]} }\ncommand {"type":"block","commands":[{"type":"call","name":"first"},{"type":"call","name":"last"}]}\n';
        const result = edited(source, [
            { command: { name: 'new', type: 'call' }, index: 0, kind: 'insert-command', parentPath: [0, 'onTrue'] },
            { command: { name: 'middle', type: 'call' }, index: 1, kind: 'insert-command', parentPath: [1, 'commands'] },
        ]);
        expect(result.sourceText).toContain('"custom":{"keep": [1,  2]}, "onTrue": [{"name":"new","type":"call"}]');
        expect(result.scene.commands[1].commands).toEqual([{ name: 'first', type: 'call' }, { name: 'middle', type: 'call' }, { name: 'last', type: 'call' }]);
        const moved = editSceneSource(result.document, [{ index: 3, kind: 'move-command', parentPath: [1, 'commands'], path: [1, 'commands', 0] }]);
        expect(moved.success).toBe(true);
        if (!moved.success) return;
        expect(moved.scene.commands[1].commands).toEqual([{ name: 'middle', type: 'call' }, { name: 'last', type: 'call' }, { name: 'first', type: 'call' }]);
        const deleted = editSceneSource(moved.document, [{ kind: 'delete-command', path: [1, 'commands', 1] }]);
        expect(deleted.success && deleted.scene.commands[1].commands).toEqual([{ name: 'middle', type: 'call' }, { name: 'first', type: 'call' }]);
    });

    it('rejects descendant moves, opaque plugin collections and unsafe batches', () => {
        const source = 'if flag == true:\n  aria: "A" [lineId="a"]\ncommand {"type":"plugin.raw","payload":{"type":"block","commands":[]}}\n';
        for (const edits of [
            [{ index: 0, kind: 'move-command', parentPath: [0, 'onTrue'], path: [0] }],
            [{ command: dialogue('new'), index: 0, kind: 'insert-command', parentPath: [1, 'payload', 'commands'] }],
            [{ kind: 'delete-command', path: [0] }, { kind: 'delete-command', path: [0, 'onTrue', 0] }],
            [{ command: dialogue('new'), index: -1, kind: 'insert-command', parentPath: [] }],
        ] as SourceEdit[][]) {
            const result = editSceneSource(parsed(source).document, edits);
            expect(result.success).toBe(false);
            expect(result).not.toHaveProperty('sourceText');
        }
    });

    it('rejects non-JSON and cyclic insertion payloads rather than silently changing them', () => {
        const cyclic: BaseCommand = { type: 'plugin.cyclic' };
        cyclic.payload = cyclic;
        for (const command of [cyclic, { payload: undefined, type: 'plugin.undefined' }, { payload: Number.NaN, type: 'plugin.number' }, { payload: new Date(), type: 'plugin.date' }]) {
            const result = editSceneSource(parsed('').document, [{ command, index: 0, kind: 'insert-command', parentPath: [] }]);
            expect(result.success).toBe(false);
            expect(result).not.toHaveProperty('sourceText');
        }
    });
});

describe('explicit stable ID source materialization', () => {
    it('uses the caller allocator once per missing identity and preserves existing IDs across later edits', () => {
        const source = '# Note\r\naria: "Existing" [lineId="preserved"]\r\nchoice:\r\n  - "Yes":\r\n    aria: "Missing"\r\ncommand {"type":"dialogue","speaker":"a","text":"Raw","custom":{"keep": [1,  2]}}\r\n';
        let next = 0;
        const allocator = vi.fn(() => `stable-${++next}`);
        const result = materializeSceneSourceIds(parsed(source).document, allocator);
        expect(result.success).toBe(true);
        if (!result.success) return;
        expect(allocator).toHaveBeenCalledTimes(5);
        expect(result.scene.commands[0].lineId).toBe('preserved');
        expect(result.sourceText).toContain('"custom":{"keep": [1,  2]}, "lineId": "stable-5"');
        const again = materializeSceneSourceIds(result.document, allocator);
        expect(again.success && again.sourceText).toBe(result.sourceText);
        expect(allocator).toHaveBeenCalledTimes(5);
        expect(editSceneSource(result.document, [{ kind: 'set-field', path: [0, 'text'], value: 'Changed' }]).success).toBe(true);
    });

    it('rejects duplicate or invalid allocator results atomically', () => {
        const source = 'aria: "A"\naria: "B"\n';
        for (const allocate of [() => 'duplicate', () => '', () => ' whitespace ']) {
            const result = materializeSceneSourceIds(parsed(source).document, allocate);
            expect(result.success).toBe(false);
            expect(result).not.toHaveProperty('sourceText');
        }
    });

    it('materializes a chapter in one transaction without regenerating handwritten lines', () => {
        const source = Array.from({ length: 2000 }, (_, index) => `aria: "Line ${index}" # direction ${index}\r\n`).join('');
        let next = 0;
        const result = materializeSceneSourceIds(parsed(source).document, () => `line-${++next}`);
        expect(result.success).toBe(true);
        if (!result.success) return;
        expect(result.scene.commands).toHaveLength(2000);
        expect(result.sourceText.startsWith('aria: "Line 0" [lineId="line-1"] # direction 0\r\n')).toBe(true);
        expect(result.sourceText.endsWith('aria: "Line 1999" [lineId="line-2000"] # direction 1999\r\n')).toBe(true);
    });
});
